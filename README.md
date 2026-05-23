# 智慧树课程自动观看脚本

基于 Puppeteer + Stealth 的智慧树 (Zhihuishu) 课程自动观看工具，模拟真实人类学习行为，自动完成课程视频/文档的观看和学习进度推进。

！！！！！！！仅供测试使用，请勿用于商业用途！！！！！！
！！！！！！！对脚本的使用请务必遵守智慧树课程协议，产生的任何法律后果，本人概不负责！！！！！！

## 项目结构

```
zhihuishu/
├── zhihuishu-auto.js   # 主脚本
├── config.json            # 配置文件（账号、课程url）
├── package.json           # npm 项目配置与依赖声明
├── package-lock.json      # 依赖版本锁定文件
├── .editorconfig          # 编辑器统一配置
├── .gitignore             # Git 忽略规则
└── node_modules/          # npm 依赖包（puppeteer 等）
```

### 主脚本

`zhihuishu-auto.js` — 适配 2026 年 5 月智慧树智慧课程页面 DOM 结构的自动化脚本。

核心流程：
- **登录** — 复用 `cookies.json` 会话，失效时自动弹登录页并截图验证码等待人工输入
- **课程遍历** — 读取课程目录页，根据 `aria-valuenow` 识别进度未满 100% 的知识单元
- **导航播放** — 直接拼接 `/learnPage/...` URL 进入学习页，解析资源卡片（`.basic-info-video-card-container`）
- **视频播放** — 定位 `.video-player-wrapper > .video-js > video`，静音、随机变速、鼠标晃动模拟真人
- **文档阅读** — 定位 `.ppt-preview-box > .ppt-preview-container`，自动滚动/翻页
- **弹窗处理** — MutationObserver 监听弹窗/答题，自动关闭
- **断点续传** — `state.json` 记录已完成的知识单元 ID，30s 健康检查，卡住自动刷新恢复

### 配置文件

| 文件 | 说明 |
|------|------|
| `config.json` | **主配置文件**。包含五个部分：<br>• `credentials` — 账号密码（留空则运行时手动输入）<br>• `course` — 目标课程 URL<br>• `behavior` — 模拟行为参数（速度 1.0~1.5x、延迟、鼠标晃动概率 0.15、健康检查间隔 30s 等）<br>• `browser` — 浏览器配置（窗口大小 1366x768、无头模式、Edge 配置文件复用）<br>• `selectors` — CSS 选择器（视频元素、弹窗按钮、答题选项等） |
| `package.json` | Node.js 项目配置。依赖：`puppeteer-extra`、`puppeteer-extra-plugin-stealth`、`puppeteer`。 |

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 编辑 config.json，填写账号密码和目标课程 URL

# 3. 运行
node zhihuishu-auto.js
```

## 运行时生成的文件

脚本运行后会生成以下临时文件（均已加入 `.gitignore`）：

| 文件/目录 | 说明 |
|-----------|------|
| `cookies.json` | 登录后的 Cookie，用于复用会话避免重复登录 |
| `state.json` | 进度状态（已完成的知识单元 ID 列表、浏览器 WebSocket 端点） |
| `log.txt` | 运行日志 |
| `captcha/` | 验证码截图（需人工识别时自动保存） |
| `.browser-profile/` | Puppeteer 持久化浏览器配置文件 |

## 依赖

| 包名 | 版本 | 用途 |
|------|------|------|
| `puppeteer` | ^22.0.0 | 无头浏览器自动化框架 |
| `puppeteer-extra` | ^3.3.6 | Puppeteer 插件增强框架 |
| `puppeteer-extra-plugin-stealth` | ^2.11.2 | 反检测插件，隐藏自动化特征 |

## 注意事项

- **配置文件安全**：`config.json` 中包含明文密码，请勿提交到公开仓库。
- **合规使用**：本工具仅供学习自动化技术使用，请遵守智慧树平台的使用条款。
- **DOM 变动**：智慧树页面结构可能随时更新，若脚本运行异常，需检查实际的 CSS 选择器是否与 `config.json` 中的 `selectors` 匹配。
