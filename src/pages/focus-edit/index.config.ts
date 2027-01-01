export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '专注编辑（实验）' })
  : { navigationBarTitleText: '专注编辑（实验）' }
