// 模块 127：资料选择器按资料库文件夹浏览（P-066 / D-174）
//
// 静态契约：真机上的「面包屑好不好点、子文件夹找不找得到」由思傅验收。
// 本模块只锁住不会把旧行为弄丢的接线：默认全量、失败降级、目录过滤、重置口径。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M127', '题答分传资料选择器的文件夹浏览（P-066）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const PICKER = 'src/components/material-picker.tsx'
const RECOG = 'src/pages/recognize/index.tsx'

m.test('A1 默认仍是「全部资料」，文件夹拉取失败不挡选文件', (c) => {
  const p = read(PICKER)
  c.ok(/const ROOT_FOLDER = 'root'/.test(p), '未归类哨兵须与后端 /api/library 同口径')
  c.ok(/useState<string \| null>\(null\)/.test(p), '当前目录初始须为 null（全部资料），不能一进来只显示未归类')
  c.ok(/fetchLibraryFolders\(\)\.catch\(/.test(p), '文件夹列表拉取失败必须降级为空数组')
  c.ok(/if \(visible && !prevVisibleRef\.current\)[\s\S]{0,200}setCurrentFolderId\(null\)/.test(p), '每次重新打开选择器都要回到全量')
})

m.test('A2 目录选择真的进入列表请求，且目录切换会重新加载', (c) => {
  const p = read(PICKER)
  c.ok(/folderId: currentFolderId \?\? undefined/.test(p), 'fetchLibrary 必须带 folderId；null 才是不传（全量）')
  const effect = p.slice(p.indexOf('fetchLibrary({'), p.indexOf('fetchLibrary({') + 900)
  c.ok(/\}, \[visible, reloadKey, scope, subjectId, currentFolderId\]\)/.test(effect), 'effect 依赖必须含 currentFolderId，否则点文件夹零请求')
  c.ok(/currentFolderId === 'root'/.test(p) || /currentFolderId === ROOT_FOLDER/.test(p), '未归类目录须走 root 哨兵')
})

m.test('A3 面包屑 + 直属子文件夹按资料库既有形式显示', (c) => {
  const p = read(PICKER)
  c.ok(/function folderPathRows\(folders: LibraryFolder\[\], folderId: string \| null \| undefined\): LibraryFolder\[\]/.test(p), '路径须保留逐层节点，供面包屑点击')
  c.ok(/depth < 32/.test(p), '路径解析须保留防环上限')
  c.ok(/全部资料<\/Text>/.test(p), '须有回到全量的面包屑')
  c.ok(/未归类<\/Text>/.test(p), '须有未归类目录')
  c.ok(/pathRows\.map\(\(f\) =>/.test(p), '面包屑须逐层可点')
  c.ok(/onClick=\{\(\) => enterFolder\(f\.id\)\}/.test(p), '子文件夹须能进入')
  c.ok(/const childFolders = folders\.filter\(/.test(p), '只显示当前目录的直属子文件夹')
  c.ok(/\(f\.parent_id \?\? null\) ===/.test(p), '按 parent_id 判层级，与资料库页同口径')
})

m.test('A4 旧能力不回退：文件夹路径文案 / 科目筛选 / 题答分传入口', (c) => {
  const p = read(PICKER)
  const rec = read(RECOG)
  c.ok(/文件夹：\{folderPath\}/.test(p), 'D-081 每条资料的所属文件夹路径仍要显示')
  c.ok(/scope === 'subject'/.test(p), 'D-086 本科目筛选仍保留')
  c.ok(/pickerForBoard \? '从资料库选择来源文件' : '从资料库选择文档'/.test(rec), '题答分传仍走同一个 MaterialPicker')
  c.ok(/这个文件夹还没有资料\\n点上方「全部资料」返回/.test(p), '空目录要说明如何返回，不许说「资料库暂无内容」')
})

export default m
