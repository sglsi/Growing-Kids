export default typeof definePageConfig === 'function'
  ? definePageConfig({ navigationBarTitleText: '记录此刻' })
  : { navigationBarTitleText: '记录此刻' }
