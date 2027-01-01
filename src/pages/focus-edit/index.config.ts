export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '专注编辑（实验）', disableScroll: true })
  : { navigationBarTitleText: '专注编辑（实验）', disableScroll: true }
