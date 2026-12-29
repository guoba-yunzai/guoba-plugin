import {_paths} from '#guoba.platform'

// 折叠组只影响布局，自动显示菜单时按组内原有配置项计数。
function countConfigItems(schemas) {
  if (!Array.isArray(schemas)) return 0
  return schemas.reduce((count, schema) => {
    const size = schema?.component === 'GCollapse' ? countConfigItems(schema.componentProps?.schemas) : 1
    return count + size
  }, 0)
}

/**
 * 判断插件是否显示在菜单中
 * @param supportObject
 * @return {boolean}
 */
export function parseShowInMenu(supportObject) {
  let showInMenu = supportObject.pluginInfo?.showInMenu ?? 'auto'
  if (showInMenu === false || showInMenu === 'false') {
    return false
  }
  if (showInMenu === true || showInMenu === 'true') {
    return true
  }
  if (showInMenu === 'auto') {
    return countConfigItems(supportObject.configInfo?.schemas) >= 3
      && typeof supportObject.configInfo?.getConfigData === 'function'
  }
  return false
}

/**
 * 获取插件图标路径
 * @param pluginInfo
 * @return {string|*}
 */
export function getPluginIconPath(pluginInfo) {
  return pluginInfo?.iconPath ? `${_paths.server.realMountPrefix}/api/plugin/s/${pluginInfo.name}/icon` : void 0
}
