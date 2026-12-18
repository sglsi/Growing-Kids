export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '记忆' })
  : { navigationBarTitleText: '记忆' }
