export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '学习手册' })
  : { navigationBarTitleText: '学习手册' }
