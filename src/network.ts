import Taro from '@tarojs/taro'
import { ensureBackendAwake, isConnError } from '@/services/wake'
import {
    clearAuthToken,
    ensureAuthToken,
    isFormalLoggedIn,
    readAuthBootstrapFailure,
    silentRelogin,
    tokenForRequest,
} from '@/services/auth-bootstrap'

/**
 * 网络请求模块
 * 封装 Taro.request、Taro.uploadFile、Taro.downloadFile，自动添加项目域名前缀
 * 如果请求的 url 以 http:// 或 https:// 开头，则不会添加域名前缀
 *
 * IMPORTANT: 项目已经全局注入 PROJECT_DOMAIN
 * IMPORTANT: 除非你需要添加全局参数，如给所有请求加上 header，否则不能修改此文件
 *
 * 2026-10-24 全局能力（经思傅确认）：request 遇连接类错误（后端挂了/电脑重启）
 * 时自动唤醒后端并重放一次——替代已取消的看门狗机制。详见 services/wake.ts。
 *
 * 2026-10-27 全局能力（OPS-18 R-技术-09 严格令牌化）：后端起严格令牌模式后，
 * 业务请求必须带 `X-Auth-Token`。首次启动无令牌 / 令牌过期会得到 401，这里
 * 统一换令牌并重放一次——**所有调用方都不用改**（40+ 处 Network.request 无感）。
 */
export namespace Network {
    /**
     * 🔴 D-145/D-146：本地是否处于**正式账号**登录态（实现见 auth-bootstrap，直读 storage）。
     *
     * 为什么在换牌前要问这一句：`ensureAuthToken()` 换的是**匿名**令牌。
     * 正式用户若因「账号已被清理/令牌指向死号」被 401，旧逻辑会默默把他换成匿名身份
     * ⇒ 头像昵称没了、数据"全丢"。但 D-146 修正了「什么都不做」的死路：
     * 正式号 401 改为走 `silentRelogin()`（wx.login 拿回同一 openid 的令牌）再重放。
     */
    const formalLoggedIn = isFormalLoggedIn

    /**
     * 🔴 D-146：控制台去重。iOS 上令牌一失效，一屏十几个请求同时 401，
     * 每条都 warn ⇒ 用户看到「大量黄色提示」。这里同一 key 30s 内只打印一次。
     */
    const warnThrottle = new Map<string, number>()
    const warnOnce = (key: string, ...args: unknown[]) => {
        const now = Date.now()
        const last = warnThrottle.get(key) || 0
        if (now - last < 30_000) return
        warnThrottle.set(key, now)
        console.warn(...args)
    }

    /** 换牌诊断：返回 '' 表示换不到新牌，把失败证据一并带出去（页面显示原因码） */
    const authRebuildHint = (): string => {
        const f = readAuthBootstrapFailure()
        if (!f) return ''
        return `stage=${f.stage}${f.statusCode ? ` status=${f.statusCode}` : ''}${f.detail ? ` ${f.detail}` : ''}`
    }

    const createUrl = (url: string): string => {
        if (url.startsWith('http://') || url.startsWith('https://')) {
            return url
        }
        // 兜底：编译期 PROJECT_DOMAIN 为空（未配置 .env.local / PROJECT_DOMAIN）时，
        // H5 端保持相对路径走 devServer 代理；小程序端没有相对路径概念，
        // 必须补全为绝对地址，否则微信直接报 `request:fail invalid url "/api/..."`。
        const base = PROJECT_DOMAIN || (TARO_ENV === 'h5' ? '' : 'http://127.0.0.1:3001')
        return `${base}${url}`
    }

    export const request: typeof Taro.request = option => {
        let retried = false
        let tokenRetried = false
        // 跑一次原请求（保留 option.success/fail 回调语义，同时 promise 化）
        const run = (overrideHeaders?: Record<string, string>) =>
            new Promise<Taro.request.SuccessCallbackResult>((resolve, reject) => {
                Taro.request({
                    ...option,
                    header: overrideHeaders ? { ...(option.header as Record<string, string>), ...overrideHeaders } : option.header,
                    url: createUrl(option.url),
                    success: (res) => {
                        option.success?.(res)
                        resolve(res)
                    },
                    fail: (err) => {
                        option.fail?.(err)
                        reject(err)
                    },
                })
            })
        // 类型说明：Taro.request 的 RequestTask<T> 泛型在包装场景无法精确保持，
        // 此处收敛为 any（调用方均按 Promise<Taro.request.SuccessCallbackResult> 使用，
        // 无人使用 task.abort()——已全仓确认）。
        return (async () => {
            // 🔴 D-146：出手前就带牌。旧实现从不主动加 `X-Auth-Token`，全靠
            // 「401 → 换牌 → 重放」兜底；调用方（如 `listMemories`）没写 header
            // 时第一次必然裸奔，一旦兜底那条路被挡住，页面就永久空白。
            const preToken = await tokenForRequest()
            const preHeaders = preToken ? { 'X-Auth-Token': preToken } : undefined
            let res: Taro.request.SuccessCallbackResult
            try {
                res = await run(preHeaders)
            } catch (err) {
                // 仅连接类错误触发「唤醒→重放」；业务错误（4xx/5xx）与域名校验问题不碰
                if (retried || !isConnError(err)) throw err
                retried = true
                warnOnce('conn', '[network] 连接失败，尝试唤醒后端', String((err as { errMsg?: string })?.errMsg || err))
                const ok = await ensureBackendAwake()
                if (!ok) throw err
                res = await run(preHeaders)
            }

            // ---- 401：换令牌后重放一次（严格令牌模式的引导） ----
            if (res.statusCode === 401 && !tokenRetried) {
                tokenRetried = true
                // 🔴 D-141：iOS 真机上 401 响应体偶发是**JSON 字符串**而不是对象
                // （Taro/微信底层对 401 + charset 的解析路径与 200 不同）。旧实现
                // 直接读 `res.data.data.reason` ⇒ reason 永远 undefined ⇒ 不清旧令牌
                // ⇒ ensureAuthToken() 原样返回那张失效牌 ⇒ 重放还是 401 ⇒ 页面显示
                // 「登录状态已失效，请重新进入小程序」。与 upload/download 的
                // authReason() 同口径：先解析字符串，再取 reason。
                let parsed: unknown = res.data
                if (typeof parsed === 'string') {
                    try { parsed = JSON.parse(parsed) } catch { /* 非 JSON，按无 reason 处理 */ }
                }
                const reason = (parsed as { data?: { reason?: string; code?: string } })?.data?.reason
                const headerKeys = Object.keys((option.header || {}) as Record<string, string>)
                const sentToken = !!preToken || headerKeys.some((k) => k.toLowerCase() === 'x-auth-token')
                // D-146：正式登录用户**不降级成匿名**，但也不许「什么都不做」。
                // 走静默重登（wx.login → /api/auth/login）拿回同一 openid 的令牌再重放；
                // 重登也失败才如实 401，让页面提示「请重新登录」。
                if (formalLoggedIn()) {
                    const fresh = await silentRelogin()
                    if (fresh) {
                        warnOnce('formal-relogin-ok', '[network] 正式账号令牌失效 → 静默重登成功，重放请求', reason || '')
                        return run({ 'X-Auth-Token': fresh }) as any
                    }
                    warnOnce('401-formal', '[network] 401 且正式账号静默重登失败，交由页面提示重新登录', reason || '', authRebuildHint())
                    return res as any
                }
                // 401 一律清牌：生产日志实证「令牌签名有效但用户已不存在」时，
                // reason 是 NEED_AUTH_TOKEN 而不是 TOKEN_INVALID，按旧条件清不掉。
                if (reason === 'TOKEN_INVALID' || reason === 'NEED_AUTH_TOKEN' || sentToken) clearAuthToken()
                // 🔴 force=true 是关键：旧实现不清牌时 ensureAuthToken() 会把同一张死牌原样返回，
                // 重放必然再 401，用户看到的就是「身份校验没通过」。
                const token = await ensureAuthToken(true)
                if (token) {
                    warnOnce('401-retry', '[network] 401 → 已换取身份令牌，重放请求', reason || '')
                    return run({ 'X-Auth-Token': token }) as any
                }
                warnOnce('401-fail', '[network] 401 → 换不到新令牌，按原错误返回', reason || '', authRebuildHint())
            }
            return res as any
        })() as any
    }

    /** 从 401 响应体里取 reason（upload/download 的 data 可能是 JSON 字符串） */
    const authReason = (data: unknown): string | undefined => {
        let parsed: unknown = data
        if (typeof parsed === 'string') {
            try { parsed = JSON.parse(parsed) } catch { return undefined }
        }
        return (parsed as { data?: { reason?: string } })?.data?.reason
    }

    /**
     * D-135（2026-11-22，iOS 真机上传失败）：request / upload / download 三路同口径的
     * 401 自愈。旧实现只有 request 会在 401 后换令牌重放，upload/download 直接把
     * 401 抛给调用方 ⇒ iOS 上「题答分传的图片上传失败」「导入文档失败」，
     * 而同一页面的其它请求却能自动恢复（它们走 Network.request）。
     *
     * 出手前先 ensureAuthToken()：首次启动/清缓存后**第一个动作就是上传**时，
     * 不必先吃一个 401 再重传几 MB 的图片（微信 uploadFile 硬超时 60s）。
     * 令牌过期则清掉再换；换不到就原样返回，让调用方拿到真实错误而非假成功。
     */
    async function withAuthRetry<T extends { statusCode: number; data?: unknown }>(
        run: (headers?: Record<string, string>) => Promise<T>,
    ): Promise<T> {
        // D-146：出手前取牌并**真的带上**（旧实现只 ensure 不带，等于只对
        // 自己写了 header 的调用方有用）；过期牌不发，避免公开路由被 401。
        const preToken = await tokenForRequest()
        const preHeaders = preToken ? { 'X-Auth-Token': preToken } : undefined
        let res: T
        try {
            res = await run(preHeaders)
        } catch (e) {
            // 🔴 D-141：部分 iOS 基础库把 HTTP 401 直接走 fail 回调（不进 success），
            // 旧实现连 401 都看不到 ⇒ 不换牌、直接把「上传失败」抛给用户。
            const text = String((e as { errMsg?: string })?.errMsg || e || '')
            if (!/401|TOKEN_INVALID|登录状态已失效/.test(text)) throw e
            if (formalLoggedIn()) {
                const fresh = await silentRelogin()
                if (fresh) return run({ 'X-Auth-Token': fresh })
                warnOnce('up-formal', '[network] 上传/下载 401 且正式账号静默重登失败', authRebuildHint())
                throw e
            }
            clearAuthToken()
            const retryToken = await ensureAuthToken(true)
            if (!retryToken) throw e
            warnOnce('up-retry', '[network] 上传/下载 fail 回调里识别到 401，换牌重放', text.slice(0, 120))
            return run({ 'X-Auth-Token': retryToken })
        }
        if (res.statusCode !== 401) return res
        const reason = authReason(res.data)
        if (formalLoggedIn()) {
            const fresh = await silentRelogin()
            if (fresh) return run({ 'X-Auth-Token': fresh })
            warnOnce('up-401-formal', '[network] 上传/下载 401 且正式账号静默重登失败，交由页面提示重新登录', reason || '', authRebuildHint())
            return res
        }
        // D-145：无条件清牌 + 强制换新牌（reason 可能只是 NEED_AUTH_TOKEN 而令牌却是死号）
        clearAuthToken()
        const token = await ensureAuthToken(true)
        if (!token) {
            warnOnce('up-401-fail', '[network] 上传/下载 401 → 换不到新令牌，按原错误返回', reason || '', authRebuildHint())
            return res
        }
        warnOnce('up-401-retry', '[network] 401 → 已换取身份令牌，重放上传/下载请求', reason || '')
        return run({ 'X-Auth-Token': token })
    }

    export const uploadFile: typeof Taro.uploadFile = ((option: Parameters<typeof Taro.uploadFile>[0]) => {
        // success/fail/complete 收归到最终结果统一触发：401 中间响应不能让调用方
        // 误判「上传成功」，也不能让 complete 提前跑掉（原有回调语义仍保留）。
        const { success, fail, complete, ...rest } = option
        const run = (headers?: Record<string, string>) =>
            new Promise<Taro.uploadFile.SuccessCallbackResult>((resolve, reject) => {
                Taro.uploadFile({
                    ...rest,
                    header: headers
                        ? { ...((option.header || {}) as Record<string, string>), ...headers }
                        : option.header,
                    url: createUrl(option.url),
                    success: resolve,
                    fail: reject,
                })
            })
        return withAuthRetry(run).then(
            (res) => { success?.(res); complete?.(res as any); return res },
            (err) => { fail?.(err as any); complete?.(err as any); throw err },
        ) as any
    }) as typeof Taro.uploadFile

    export const downloadFile: typeof Taro.downloadFile = ((option: Parameters<typeof Taro.downloadFile>[0]) => {
        const { success, fail, complete, ...rest } = option
        const run = (headers?: Record<string, string>) =>
            new Promise<Taro.downloadFile.FileSuccessCallbackResult>((resolve, reject) => {
                Taro.downloadFile({
                    ...rest,
                    header: headers
                        ? { ...((option.header || {}) as Record<string, string>), ...headers }
                        : option.header,
                    url: createUrl(option.url),
                    success: resolve,
                    fail: reject,
                })
            })
        return withAuthRetry(run).then(
            (res) => { success?.(res); complete?.(res as any); return res },
            (err) => { fail?.(err as any); complete?.(err as any); throw err },
        ) as any
    }) as typeof Taro.downloadFile
}
