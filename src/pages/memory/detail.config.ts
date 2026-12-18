export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '记忆详情' })
  : { navigationBarTitleText: '记忆详情' }
