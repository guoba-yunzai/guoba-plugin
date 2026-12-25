import {autowired, Result} from '#guoba.framework';
import {ApiController, GuobaSupportMap, cfg} from '#guoba.platform'

export default class PluginController extends ApiController {

  pluginService = autowired('pluginService')

  constructor(guobaApp) {
    super('/plugin', guobaApp)
  }

  registerRouters() {
    // 获取plugin列表
    this.get('/list', this.getPlugins)
    // 获取plugin readme
    this.get('/readme', this.getPluginReadme)

    // 安装plugin
    this.put('/install', this.installPlugin)
    // 批量安装plugin
    this.put('/install-batch', this.installPluginBatch)
    // 卸载plugin
    this.put('/uninstall', this.uninstallPlugin)

    // 获取plugin icon（直接显示图片）
    this.get('/s/:pluginName/icon', this.getPluginIcon)
    // 获取plugin配置数据
    this.get('/s/:pluginName/config', this.getPluginConfig)
    // 设置plugin配置数据
    this.put('/s/:pluginName/config', this.setPluginConfig)

    // 执行操作
    this.post('/do/:pluginName/action', this.doAction)
  }

  /**
   * 获取插件列表
   * @param req.query.force 是否清空缓存强制刷新
   * @return {Promise<Result>}
   */
  async getPlugins(req) {
    let {force} = req.query
    force = force === 'true'
    let data = await this.pluginService.getPlugins(force)
    return Result.ok(data)
  }

  async getPluginReadme(req) {
    let {link, force} = req.query
    force = force === 'true'
    let text = await this.pluginService.getReadmeText(link, force)
    return Result.ok(text)
  }

  /**
   * 校验安装链接，返回 { link } 或 { error }
   * 单个安装和批量安装共用同一套安全校验，避免批量接口绕过白名单。
   */
  checkInstallLink(link) {
    if (!link || typeof link !== 'string') {
      return {error: 'link不能为空'}
    }
    link = link.trim()
    if (/[;&|`$(){}#!<>]/.test(link)) {
      return {error: '链接包含非法字符'}
    }
    const whitelist = cfg.get('base.gitInstallWhitelist') || ['github.com', 'gitee.com', 'gitlab.com', 'gitcode.com']
    let parsed
    try {
      parsed = new URL(link)
    } catch {
      return {error: '无效的仓库地址'}
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return {error: '仅支持 http/https 协议'}
    }
    const hostname = parsed.hostname.toLowerCase()
    if (!whitelist.some(domain => hostname === domain || hostname.endsWith('.' + domain))) {
      return {error: `不允许从 ${hostname} 安装插件，请在锅巴设置中添加白名单`}
    }
    return {link}
  }

  async installPlugin(req) {
    let {link, autoRestart = true, autoNpmInstall = true} = req.body
    const checked = this.checkInstallLink(link)
    if (checked.error) {
      return Result.error(checked.error)
    }
    let text = await this.pluginService.installPlugin(checked.link, autoRestart, autoNpmInstall)
    return Result.ok(text)
  }

  /**
   * 批量安装插件
   * @param req.body.links 插件 Git 地址数组
   * @param req.body.autoRestart 全部安装完成后是否自动重启（默认 true）
   * @param req.body.autoNpmInstall 是否自动安装依赖（默认 true）
   */
  async installPluginBatch(req) {
    let {links, autoRestart = true, autoNpmInstall = true} = req.body
    if (!Array.isArray(links) || links.length === 0) {
      return Result.error('links不能为空')
    }
    // 先校验整批链接，任何一个不合法都不执行安装，避免装入一半才发现问题
    const checkedLinks = []
    for (const link of links) {
      const checked = this.checkInstallLink(link)
      if (checked.error) {
        return Result.error(checked.error)
      }
      if (!checkedLinks.includes(checked.link)) {
        checkedLinks.push(checked.link)
      }
    }
    let text = await this.pluginService.installPluginBatch(checkedLinks, autoRestart, autoNpmInstall)
    return Result.ok(text)
  }

  async uninstallPlugin(req) {
    let {name} = req.body
    name = name?.toString?.()?.trim?.()
    if (!name) {
      return Result.error('name不能为空')
    }
    let nameArr = name.split(',')
    if (nameArr.length === 0) {
      return Result.error('name不能为空')
    }
    if (nameArr.includes('miao-plugin')) {
      return Result.error('抱歉，由于miao-plugin是重要插件，不能卸载！')
    }
    let text = await this.pluginService.uninstallPluginBatch(nameArr)
    return Result.ok(text)
  }

  getSupport(pluginName) {
    let supportObject = GuobaSupportMap.get(pluginName)
    if (!supportObject) {
      throw '该插件不支持锅巴'
    }
    return supportObject
  }

  // 获取插件icon（如果有）
  getPluginIcon(req, res) {
    let {pluginName} = req.params
    let supportObject = this.getSupport(pluginName)
    let {pluginInfo} = supportObject
    if (!pluginInfo || !pluginInfo.iconPath) {
      return Result.error('该插件没有配置iconPath')
    }
    res.sendFile(pluginInfo.iconPath)
    return Result.VOID
  }

  // 获取插件配置数据（如果有）
  async getPluginConfig(req) {
    let {pluginName} = req.params
    let supportObject = this.getSupport(pluginName)
    let {configInfo} = supportObject
    let getConfigData = configInfo?.getConfigData
    if (typeof getConfigData !== 'function') {
      return Result.error('该插件没有配置getConfigData')
    }
    return Result.ok(await getConfigData())
  }

  // 设置插件配置数据
  async setPluginConfig(req) {
    let {pluginName} = req.params
    let supportObject = this.getSupport(pluginName)
    let {configInfo} = supportObject
    let setConfigData = configInfo?.setConfigData
    if (typeof setConfigData !== 'function') {
      return Result.error('该插件没有配置setConfigData')
    }
    let flag = await setConfigData(req.body, {Result})
    if (flag instanceof Result) {
      return flag
    }
    return Result.ok(flag)
  }

  // 执行插件的 action
  async doAction(req) {
    const {pluginName} = req.params
    const body = req.body
    const supportObject = this.getSupport(pluginName)
    const {configInfo} = supportObject
    const actions = configInfo?.actions
    if (!actions) {
      return Result.error('没有配置 actions')
    }
    const action = actions[body.action]
    if (!action) {
      return Result.error(`action "${body.action}" 不存在`)
    }
    if (typeof action !== 'function') {
      return Result.error(`action "${body.action}" 不是一个方法`)
    }
    return action(body.args, {Result})
  }

}
