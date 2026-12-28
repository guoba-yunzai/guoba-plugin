import os from "os"
import fs from "fs"
import path from "path"
import lodash from "lodash"
import fetch from "node-fetch"
import { exec, spawn } from "child_process"
import { Service, GuobaError } from "#guoba.framework"
import { _paths, cfg, Constant, GuobaSupportMap, PluginsMap } from "#guoba.platform"
import { BotActions } from "#guoba.utils"
import { parsePluginsIndexByLocal, parseReadmeLink } from "../../helper/pluginsIndex.js"
import { getPluginIconPath, parseShowInMenu } from "../../utils/pluginUtils.js"
import { resolvePathWithinRoot, validatePathSegment } from "../../utils/safePath.js"

function getInstallName(link) {
  return link.split("/").pop().replace(/\.git$/, "")
}

export default class IPluginService extends Service {
  constructor(app) {
    super(app)
    // 获取插件列表，填充GuobaSupportMap
    this.loadPlugining = this.getPlugins()
  }

  /**
   * 获取所有插件
   * @param force 是否清空缓存强制刷新
   * @return {Promise<*>}
   */
  async getPlugins(force = false) {
    let remotePlugins = await this.getRemotePlugins(force)
    let localPlugins = await this.readLocalPlugins(this.pluginsPath)
    for (let rp of remotePlugins) {
      let idx = localPlugins.findIndex(
        ({ name }) => lodash.toLower(name) === lodash.toLower(rp.name),
      )
      if (idx > -1) {
        let lp = localPlugins[idx]
        Object.assign(rp, lp, { installed: true })
        localPlugins.splice(idx, 1)
      }
    }
    if (localPlugins.length > 0) {
      for (let plugin of localPlugins) {
        remotePlugins.push({
          isV2: false,
          isV3: false,
          isDeleted: false,
          title: plugin.name,
          name: plugin.name,
          link: "",
          author: "未知",
          authorLink: "",
          description: "",
          installed: true,
          ...plugin,
        })
      }
    }
    // 处理config等信息
    for (let plugin of remotePlugins) {
      // 判断是否配置了 iconPath
      plugin.iconPath = getPluginIconPath(plugin)
      // 判断是否支持guoba
      let supportObject = GuobaSupportMap.get(plugin.name)
      if (!supportObject) {
        continue
      }
      // 判断是否支持配置项
      let { configInfo } = supportObject
      if (configInfo && configInfo.schemas && typeof configInfo.getConfigData === "function") {
        plugin.hasConfig = true
        plugin.schemas = configInfo.schemas
        plugin.showInMenu = parseShowInMenu(supportObject)
      }
    }
    // 已安装的插件，排在前面
    return remotePlugins.sort((a, b) => {
      if (a.installed && !b.installed) {
        return -1
      }
      if (!a.installed && b.installed) {
        return 1
      }
      return 0
    })
  }

  /**
   * 读取本地插件信息
   * @param pluginsPath
   * @return {object[]}
   */
  async readLocalPlugins(pluginsPath) {
    let files = fs.readdirSync(pluginsPath)
    let plugins = []
    for (let name of files) {
      if (this.exclude && this.exclude.includes(name)) {
        continue
      }
      let filePath = path.join(pluginsPath, name)
      let stat = fs.statSync(filePath)
      if (stat.isDirectory()) {
        let jsPath = path.join(filePath, "index.js")
        if (fs.existsSync(jsPath) || fs.existsSync(path.join(filePath, ".git/"))) {
          let plugin = {
            name: name.toLowerCase(),
          }
          jsPath = path.join(filePath, "guoba.support.js")
          // 判断是否支持锅巴
          if (fs.existsSync(jsPath)) {
            try {
              // 判断是否是windows系统
              if (os.platform() === "win32") {
                jsPath = "file:///" + jsPath
              }
              let { supportGuoba } = await import(jsPath + "?" + Date.now())
              if (typeof supportGuoba === "function") {
                // TODO 传什么参数？待定
                let supportObject = supportGuoba()
                if (supportObject.pluginInfo) {
                  plugin = Object.assign(plugin, supportObject.pluginInfo)
                }
                // 注册进锅巴
                GuobaSupportMap.set(plugin.name, supportObject)
              } else {
                throw "supportGuoba必须要定义成一个方法！"
              }
            } catch (e) {
              logger.error(
                `[Guoba] 载入"${plugin.name}"插件的"guoba.support.js"失败：` + (e.message || e),
              )
            }
          }
          PluginsMap.set(plugin.name, plugin)
          plugins.push(plugin)
        }
      }
    }
    return plugins
  }

  /**
   * 获取远程插件列表
   * @param force 是否清空缓存强制刷新
   * @return {Promise<*>}
   */
  async getRemotePlugins(force = false) {
    let redisKey = Constant.REDIS_PREFIX + "plugins"
    let remotePlugins = null
    if (!force) {
      remotePlugins = await redis.get(redisKey)
    }
    if (remotePlugins) {
      return JSON.parse(remotePlugins)
    }
    try {
      const remotesMap = await parsePluginsIndexByLocal()
      if (!remotesMap) {
        return []
      }
      const { topPlugins = [], plugins = [], gamePlugins = [] } = remotesMap
      remotePlugins = [...topPlugins, ...plugins, ...gamePlugins]
    } catch (e) {
      logger.error(e)
    }
    // 读取失败……
    if (!remotePlugins || remotePlugins.length === 0) {
      return []
    }
    redis.set(redisKey, JSON.stringify(remotePlugins), { EX: 3600 * 6 })
    return remotePlugins
  }

  async getReadmeText(link, force = false) {
    let redisKey = Constant.REDIS_PREFIX + "plugin:readme:" + link
    let text = null
    if (!force) {
      text = await redis.get(redisKey)
    }
    if (text) {
      return text
    }
    let arr = link.split("/")
    let name = (arr.pop() || "").trim().replace(/\.git$/, "")
    let author = arr.pop()
    let url = ""
    if (/github\.com/i.test(link)) {
      url = `https://raw.githubusercontent.com/${author}/${name}/{branch}`
    } else if (/gitee\.com/i.test(link)) {
      url = `https://gitee.com/${author}/${name}/raw/{branch}`
    }
    if (url) {
      let baseUrl = ""
      let branches = ["master", "main"]
      for (let branch of branches) {
        baseUrl = url.replace("{branch}", branch)
        let response = await fetch(`${baseUrl}/README.md`)
        if (response.status === 200) {
          text = await response.text()
          break
        }
      }
      if (text) {
        text = parseReadmeLink(text, baseUrl)
        redis.set(redisKey, text, { EX: 3600 * 12 })
        return text
      }
    }
    return ""
  }

  async installPlugin(link, autoRestart, autoNpmInstall) {
    const [result] = await this.installPluginBatch([link], autoRestart, autoNpmInstall)
    return result
  }

  /** 校验整批目标，逐个克隆仓库，最后在云崽工作区统一安装依赖。 */
  async installPluginBatch(links, autoRestart = true, autoNpmInstall = true) {
    if (this.installing) {
      throw new GuobaError("正在安装插件，请等待完成后再试")
    }
    const plugins = links.map(link => {
      const name = getInstallName(link)
      return { link, name, pluginPath: this.getPluginPath(name) }
    })

    this.installing = true
    try {
      await this.initBotMethods()
      const results = []
      const pendingDependencies = []
      for (const plugin of plugins) {
        try {
          const result = await this.clonePlugin(plugin)
          if (
            result.status === "success" &&
            autoNpmInstall &&
            (await Bot.fsStat(path.join(plugin.pluginPath, "package.json")))
          ) {
            pendingDependencies.push({ name: plugin.name, result })
          }
          results.push(result)
        } catch (error) {
          logger.error(error)
          results.push({
            status: "error",
            message: `插件 ${plugin.name} 安装失败：${error.message || error}`,
          })
        }
      }

      if (pendingDependencies.length) {
        try {
          const { error } = await Bot.exec("pnpm install", { cwd: _paths.root })
          if (error) throw error
        } catch (error) {
          logger.error(`[Guoba] 统一安装插件依赖失败：${error}`)
          for (const { name, result } of pendingDependencies) {
            result.status = "error"
            result.message = `插件 ${name} 已下载，统一安装依赖失败：${error.message || error}`
          }
          return results
        }
      }

      if (autoRestart && results.some(result => result.status === "success")) {
        BotActions.doRestart()
      }
      return results
    } finally {
      this.installing = false
    }
  }

  async clonePlugin({ link, name, pluginPath }) {
    if (await Bot.fsStat(pluginPath)) {
      return { status: "error", message: `插件 ${name} 已安装` }
    }

    const githubReverseProxy = cfg.get("base.githubReverseProxy")
    let githubProxyUrl = cfg.get("base.githubProxyUrl")

    if (githubProxyUrl && !githubProxyUrl.endsWith("/")) {
      githubProxyUrl += "/"
    }

    const isGithubRepo = /github\.com/.test(link)

    const cloneUrl =
      isGithubRepo && githubReverseProxy && githubProxyUrl ? `${githubProxyUrl}${link}` : link

    const result = await new Promise(resolve => {
      const args = ["clone", "--depth", "1", "--single-branch", cloneUrl, pluginPath]
      logger.info(`[Guoba] 执行命令：${logger.blue("git " + args.join(" "))}`)
      const child = spawn("git", args, { windowsHide: true })
      let stdout = "",
        stderr = ""
      child.stdout.on("data", data => (stdout += data))
      child.stderr.on("data", data => (stderr += data))
      child.on("error", error => resolve({ error, stdout, stderr }))
      child.on("close", code => {
        const error = code !== 0 ? new Error(stderr || `git clone exited with code ${code}`) : null
        logger.mark(
          `[Guoba] 执行命令完成：${logger.blue("git clone")}${stdout ? `\n${stdout.trim()}` : ""}${stderr ? logger.red(`\n${stderr.trim()}`) : ""}`,
        )
        if (error) {
          logger.mark(
            `[Guoba] 执行命令错误：${logger.blue("git clone")}\n${logger.red(error.message.trim())}`,
          )
        }
        resolve({ error, stdout, stderr })
      })
    })

    if (result.error) {
      logger.error(`[Guoba] 插件安装失败：${result.error}`)
      return { status: "error", message: `插件 ${name} 安装失败\n${result.error}` }
    }

    return { status: "success", message: `插件 ${name} 安装成功` }
  }

  async uninstallPlugin(name, autoRestart = true) {
    const pluginPath = this.getPluginPath(name)
    if (this.isProtectedPlugin(name)) {
      throw new GuobaError("miao-plugin 是重要插件，不能卸载！")
    }
    await this.initBotMethods()
    if (await Bot.fsStat(pluginPath)) {
      let result = await Bot.rm(pluginPath)
      if (!result) {
        logger.error(`[Guoba] 插件卸载失败`)
        return { status: "error", message: `插件 ${name} 卸载失败` }
      } else {
        if (autoRestart) {
          BotActions.doRestart()
        }
        logger.info(`[Guoba] 插件 ${name} 卸载成功`)
        return { status: "success", message: `插件 ${name} 卸载成功` }
      }
    } else {
      return { status: "error", message: `插件 ${name} 不存在` }
    }
  }

  /**
   * 批量卸载插件
   * @param {string[]} nameArr
   */
  async uninstallPluginBatch(nameArr) {
    // 先验证整批参数，避免中途发现非法路径时已经删除了部分插件。
    if (!Array.isArray(nameArr) || !nameArr.length) {
      throw new GuobaError("插件名称不能为空！")
    }
    for (const name of nameArr) {
      this.getPluginPath(name)
      if (this.isProtectedPlugin(name)) {
        throw new GuobaError("miao-plugin 是重要插件，不能卸载！")
      }
    }
    let texts = []
    for (const [index, name] of nameArr.entries()) {
      // 最后一个插件卸载时自动重启
      let { message } = await this.uninstallPlugin(name, index === nameArr.length - 1)
      texts.push(message)
    }
    return { status: "success", message: texts.join("\n") }
  }

  /** 将插件安装、卸载目标限制在插件目录内。 */
  getPluginPath(name) {
    validatePathSegment(name, "插件名称")
    const root = path.join(_paths.root, "plugins")
    const pluginPath = resolvePathWithinRoot(root, name)
    if (!path.relative(root, pluginPath)) {
      throw new GuobaError("插件名称不合法！")
    }
    return pluginPath
  }

  /** Windows 会忽略目录名大小写及尾随点、空格，按实际目录语义保护重要插件。 */
  isProtectedPlugin(name) {
    if (process.platform === "win32") name = name.replace(/[. ]+$/, "").toLowerCase()
    return name === "miao-plugin"
  }

  async initBotMethods() {
    Bot.fsStat =
      Bot.fsStat ||
      (path => {
        return new Promise(resolve => {
          fs.stat(path, (err, stats) => {
            if (err) {
              logger.trace(`[Guoba] 获取${path}状态错误：${err}`)
              resolve(false)
            } else {
              resolve(stats)
            }
          })
        })
      })

    Bot.exec =
      Bot.exec ||
      ((cmd, opts = {}) => {
        return new Promise(resolve => {
          if (!opts.quiet) {
            logger.info(`[Guoba] 执行命令：${logger.blue(cmd)}`)
          }
          opts.windowsHide = opts.windowsHide ?? true
          exec(cmd, opts, (error, stdout, stderr) => {
            resolve({ error, stdout, stderr })
            if (opts.quiet) {
              return
            }
            logger.mark(
              `[Guoba] 执行命令完成：${logger.blue(cmd)}${stdout ? `\n${String(stdout).trim()}` : ""}${stderr ? logger.red(`\n${String(stderr).trim()}`) : ""}`,
            )
            if (error) {
              logger.mark(
                `[Guoba] 执行命令错误：${logger.blue(cmd)}\n${logger.red((error?.message || error)?.trim?.() ?? "未知错误")}`,
              )
            }
          })
        })
      })

    Bot.rm =
      Bot.rm ||
      (file => {
        return new Promise(resolve => {
          fs.rm(file, { force: true, recursive: true }, err => {
            if (err) {
              logger.trace(`[Guoba] 删除${file}错误：${err}`)
              resolve(false)
            } else {
              resolve(true)
            }
          })
        })
      })
  }
}
