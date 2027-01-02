// 预加载脚本：只向页面暴露桌面端需要的几个最小能力
const { contextBridge, ipcRenderer } = require('electron');

// 一次性迁移：1.3.6 及以前随机端口导致 localStorage origin 每次变化，从主进程取回最后一次运行的旧数据
let legacyStorage = null;
try {
  legacyStorage = ipcRenderer.sendSync('native:legacy-storage');
  if (!legacyStorage || typeof legacyStorage !== 'object') legacyStorage = null;
} catch { /* 忽略，页面按无旧数据处理 */ }

contextBridge.exposeInMainWorld('weikavLegacy', legacyStorage || { settings: null, inputStats: null });

contextBridge.exposeInMainWorld('weikavNative', {
  isDesktop: true,
  platform: process.platform,
  /** 上报电量 / 连接 / 灯光开关状态给主进程（用于托盘） */
  reportState(payload) {
    ipcRenderer.send('native:state', payload);
  },
  /** 把渲染层绘制的托盘图标（PNG dataURL）交给主进程 */
  setTrayImage(dataUrl) {
    ipcRenderer.send('native:tray-image', dataUrl);
  },
  /** 最小化到托盘 */
  hideToTray() {
    ipcRenderer.send('native:window', 'hide');
  },
  /** 同步深色 / 浅色主题给主进程（Windows 标题栏与窗口控件配色） */
  setTheme(payload) {
    ipcRenderer.send('native:theme', payload && typeof payload === 'object' ? payload : { source: 'dark' });
  },
  /** 监听托盘菜单指令：refresh-battery / light-off / light-on */
  onCommand(cb) {
    const handler = (_e, cmd) => { try { cb(cmd); } catch (err) { console.error(err); } };
    ipcRenderer.on('native:command', handler);
    return () => ipcRenderer.removeListener('native:command', handler);
  },
  /** 输入统计：开启 / 关闭系统级键盘计数（只计数，不记录具体按键） */
  setInputStatsEnabled(enabled) {
    ipcRenderer.send('input-stats:enabled', !!enabled);
  },
  /** 输入统计：获取主进程权威快照与配置 */
  getInputStats() {
    return ipcRenderer.invoke('input-stats:get');
  },
  /** 输入统计：更新配置（enabled / ignoreKeyRepeat） */
  setInputStatsConfig(payload) {
    return ipcRenderer.invoke('input-stats:set-config', payload && typeof payload === 'object' ? payload : {});
  },
  /** 输入统计：清空主进程统计数据 */
  resetInputStats() {
    return ipcRenderer.invoke('input-stats:reset');
  },
  /** 输入统计：将旧版 localStorage 统计无损合并到主进程存储 */
  mergeLegacyInputStats(raw) {
    return ipcRenderer.invoke('input-stats:merge-legacy', raw);
  },
  /** 主进程推送的输入统计权威快照 */
  onInputSync(cb) {
    const handler = (_e, payload) => {
      try { cb(payload); } catch (err) { console.error(err); }
    };
    ipcRenderer.on('native:input-sync', handler);
    return () => ipcRenderer.removeListener('native:input-sync', handler);
  },
  /** 主进程批量上报的按键次数增量（兼容旧通道） */
  onInputCount(cb) {
    const handler = (_e, payload) => {
      try { cb(payload); } catch (err) { console.error(err); }
    };
    ipcRenderer.on('native:input-count', handler);
    return () => ipcRenderer.removeListener('native:input-count', handler);
  },
  /** 系统级键盘监听状态（是否可用、是否已开启） */
  onInputStatus(cb) {
    const handler = (_e, payload) => {
      try { cb(payload); } catch (err) { console.error(err); }
    };
    ipcRenderer.on('native:input-status', handler);
    return () => ipcRenderer.removeListener('native:input-status', handler);
  },
  /** 开机自启：读取状态（同步校验系统登录项） */
  getAutoStart() {
    return ipcRenderer.invoke('native:autostart-get');
  },
  /** 开机自启：写入设置（支持计划任务 0 延迟秒启与管理员最高权限模式） */
  setAutoStart(payload) {
    return ipcRenderer.invoke('native:autostart-set', payload && typeof payload === 'object' ? payload : {});
  },
  /** 以管理员权限重新启动当前应用（触发一次官方 Windows UAC 弹窗） */
  relaunchAsAdmin() {
    return ipcRenderer.invoke('native:relaunch-admin');
  },
});
