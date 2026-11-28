/**
 * 「记住上次筛选」的纯校验逻辑（P-063 P3 / D-171）
 *
 * 为什么单独抽出来：读本地存储这件事只有一层壳，真正会出错的是**存进去的值还能不能用**。
 * 例如上次筛的学科后来被删掉了，再原样恢复就会得到一个永久空列表——用户不会想到
 * 「是记忆坏了」，只会以为题目丢了。所以恢复时必须过一遍可选集合，不在集合内就回落默认。
 *
 * 🔴 零依赖：不放 Taro/React import，验证模块（M124）可直接编译真跑边界断言。
 *    真正读写 storage 的胶水在 `src/lib/filter-memory.ts`。
 */

/**
 * 取一个记忆的字符串筛选值。
 *
 * @param raw      storage 里读到的原值（缺失时 Taro 返回 `''`）
 * @param fallback 回落值（通常是「全部」的空串）
 * @param allowed  可选集合；给了就必须命中，否则回落。传 `undefined` 表示不校验
 *                 （学科 id 属于服务端数据，只能在学科列表拿到后再校验，见各页用法）
 */
export function pickRemembered<T extends string>(
  raw: unknown,
  fallback: T,
  allowed?: readonly T[],
): T {
  if (typeof raw !== 'string') return fallback
  const v = raw.trim()
  if (!v) return fallback
  if (allowed && allowed.length > 0 && !allowed.includes(v as T)) return fallback
  return v as T
}

/** 取一个记忆的开关值：只认真正的布尔，脏数据（字符串 'true'、数字 1）一律回落 */
export function pickRememberedFlag(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback
}
