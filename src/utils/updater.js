/**
 * 应用内检查更新（静态托管分发 APK）。
 *
 * 流程：启动时拉 version.json → 比对 versionCode → 弹窗确认 →
 *       uni.downloadFile 下载 APK → plus.runtime.install 拉起系统安装器。
 * 全部走 uni-app 内置 API，不需要原生插件，标准基座可直接跑。
 *
 * 分发地址：体验版 CloudBase 静态托管的 /zwlz/ 目录（稳定默认域名、无需鉴权）。
 * 发版时只改 /zwlz/ 目录下的文件：
 *   1. manifest.json 里 versionCode 加一档、versionName 升一位
 *   2. HBuilderX 云打包出新 APK
 *   3. APK 上传到 /zwlz/（文件名带版本号，如 ziwuliuzhu-2.1.2.apk）
 *   4. 更新 /zwlz/version.json 的 versionCode/versionName/url/note 四个字段
 *   5. 用户下次打开 App 就会收到更新弹窗
 *
 * 注意：真机标准基座运行时 plus.runtime.versionCode 读到的是基座的，
 * 这里用 appid / 包名判断，基座环境直接跳过检测，避免开发时误弹。
 */

// CloudBase 体验版静态托管（稳定默认域名，无需鉴权）。发版时只改 /zwlz/ 目录。
const UPDATE_BASE =
  'https://tencent-yunkaifa2026-d4a512fd020-1409644358.tcloudbaseapp.com/zwlz'

// 标准基座包名（真机运行/开发环境）：读到的是基座版本号，跳过检测避免误弹
const BASE_PACKAGES = ['io.dcloud.Pandora', 'io.dcloud.uniappx']

function str(v) {
  if (v == null) return ''
  return String(v)
}

/** 最近一次检测失败原因（空字符串=没有失败）；手动检测用它区分「已是最新」和「检查失败」 */
let lastCheckError = ''
export function getLastCheckError() {
  return lastCheckError
}

/** 取本地版本信息：优先 plus.runtime（App 端准），再退 uni.getAppBaseInfo */
function getLocalVersion() {
  let code = 0
  let pkg = ''
  try {
    // #ifdef APP-PLUS
    if (plus && plus.runtime) {
      code = Number(plus.runtime.versionCode) || 0
      pkg = str(plus.runtime.appid)
    }
    // #endif
  } catch (e) {}
  if (!code && typeof uni.getAppBaseInfo === 'function') {
    try {
      const info = uni.getAppBaseInfo()
      code = parseInt(str(info.appVersionCode), 10) || 0
      pkg = pkg || str(info.packageName) || str(info.appId)
    } catch (e) {}
  }
  return { code: code, pkg: pkg }
}

/**
 * 拉取并比对版本。本地已是最新（或基座环境/网络失败）返回 null。
 * @returns {Promise<{versionName,versionCode,url,note,force}|null>}
 */
export function checkUpdate() {
  lastCheckError = ''
  return new Promise((resolve) => {
    const local = getLocalVersion()

    // 标准基座不检测：读到的版本号是基座的，不是本应用的
    if (BASE_PACKAGES.some((p) => local.pkg && local.pkg.indexOf(p) >= 0)) {
      console.info('[UPD] 标准基座环境，跳过更新检测')
      resolve(null)
      return
    }

    // 非 App 端（H5/小程序）没有原生安装能力，不检测
    // #ifndef APP-PLUS
    resolve(null)
    return
    // #endif

    if (!local.code) {
      console.warn('[UPD] 本地版本号读取失败，跳过检测')
      resolve(null)
      return
    }

    const url = UPDATE_BASE + '/version.json?t=' + Date.now()
    uni.request({
      url: url,
      method: 'GET',
      timeout: 8000,
      success: (res) => {
        let data = res.data
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data)
          } catch (e) {
            lastCheckError = '服务器异常'
            resolve(null)
            return
          }
        }
        if (!data || typeof data !== 'object') {
          lastCheckError = '服务器异常'
          resolve(null)
          return
        }
        const remoteCode = parseInt(str(data.versionCode), 10)
        if (isNaN(remoteCode) || remoteCode <= local.code) {
          resolve(null)
          return
        }
        const downloadUrl = str(data.url)
        if (!downloadUrl) {
          lastCheckError = '服务器异常'
          resolve(null)
          return
        }
        resolve({
          versionName: str(data.versionName),
          versionCode: remoteCode,
          url: downloadUrl,
          note: str(data.note),
          force: data.force === true || str(data.force) === 'true'
        })
      },
      fail: () => {
        lastCheckError = '网络连接失败'
        // 启动时静默跳过，不打扰用户；手动检测会读 lastCheckError 给出提示
        resolve(null)
      }
    })
  })
}

/** 下载 APK 并拉起系统安装器 */
function downloadAndInstall(info) {
  uni.showLoading({ title: '下载中' })
  const task = uni.downloadFile({
    url: info.url,
    success: (res) => {
      uni.hideLoading()
      if (res.statusCode !== 200 || !res.tempFilePath) {
        uni.showToast({ title: '下载失败', icon: 'none' })
        return
      }
      // #ifdef APP-PLUS
      plus.runtime.install(
        res.tempFilePath,
        { force: false },
        () => {},
        (err) => {
          console.error('[UPD] 安装失败:', err)
          uni.showToast({ title: '安装失败', icon: 'none' })
        }
      )
      // #endif
    },
    fail: () => {
      uni.hideLoading()
      uni.showToast({ title: '下载失败', icon: 'none' })
    }
  })
  if (task && task.onProgressUpdate) {
    task.onProgressUpdate((p) => {
      // 进度百分比，uni.showLoading 的 title 不支持动态更新会重复弹，这里仅记录
      if (p.progress % 20 === 0) console.info('[UPD] 下载进度 ' + p.progress + '%')
    })
  }
}

/** 启动时检查：有新版弹窗 */
export function promptUpdate() {
  // #ifdef APP-PLUS
  checkUpdate().then((info) => {
    if (info) showUpdateDialog(info)
  })
  // #endif
}

/** 手动点「检查更新」：无论有没有新版本都给明确反馈 */
export function promptUpdateManual() {
  // #ifndef APP-PLUS
  uni.showToast({ title: '仅 App 端支持检查更新', icon: 'none' })
  return
  // #endif
  uni.showLoading({ title: '检查中' })
  checkUpdate().then((info) => {
    uni.hideLoading()
    if (info) {
      showUpdateDialog(info)
      return
    }
    const err = getLastCheckError()
    if (err) {
      uni.showToast({ title: err, icon: 'none', duration: 1800 })
      return
    }
    uni.showToast({ title: '当前已是最新版本', icon: 'none', duration: 1500 })
  })
}

function showUpdateDialog(info) {
  uni.showModal({
    title: '发现新版本 ' + info.versionName,
    content: info.note || '修复已知问题，优化体验。',
    confirmText: '立即更新',
    cancelText: info.force ? '' : '下次再说',
    showCancel: !info.force,
    success: (r) => {
      if (r.confirm) downloadAndInstall(info)
    }
  })
}
