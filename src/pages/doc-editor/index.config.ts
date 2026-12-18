export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '编辑文档' })
  : { navigationBarTitleText: '编辑文档' }
