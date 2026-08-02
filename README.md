# RadialDock Desktop

一个本地优先的 Windows 环形菜单启动器，基于 Electron 构建。

## 功能

- 单环菜单：直接启动常用应用
- 双环菜单：内环选择工作流，外环选择对应应用
- 键盘、鼠标中键、鼠标侧键和滚轮快捷键
- 按住显示、松开执行
- 按一下显示、点击执行
- 扫描本机应用和手动选择应用
- 系统应用入口
- 扇区颜色、高亮颜色和展开动画速度调整
- 快捷键冲突检测

## 运行

需要 Windows 和 Node.js。

```powershell
npm install
npm start
```

## 测试

```powershell
npm run status
npm run self-test
```

## 配置和隐私

应用配置保存在当前 Windows 用户的应用数据目录中，不包含在源码仓库内。

应用图标会在本机扫描或选择应用时动态读取。本源码包不包含个人电脑上的应用图标、图标缓存、扫描结果或个人快捷方式路径。

## 项目文件

- `src/main.js`：Electron 主进程和快捷键注册
- `src/app.html`：设置界面
- `src/launcher.html`：桌面环形菜单
- `src/preload.js`：渲染进程桥接
- `src/mouse-hook.ps1`：Windows 鼠标按键监听
- `使用教程.html`：中文使用教程

## License

本项目采用 MIT License，详见 `LICENSE`。
