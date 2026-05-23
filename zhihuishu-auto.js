/**
 * ============================================================
 *  智慧树 (Zhihuishu) 课程自动观看脚本
 *  ============================================================
 *
 *  DOM 结构（2026-05 实测）：
 *  课程目录: .item-content[knowledgeid] + .el-progress[aria-valuenow]
 *  学习页:   /learnPage/... 右侧资源卡 .basic-info-video-card-container
 *  视频播放: .video-player-wrapper > .video-js > <video>
 *  文档阅读: .ppt-preview-box > .ppt-preview-container
 *
 *  使用方式：
 *    node zhihuishu-auto.js
 *    node zhihuishu-auto.js --login-only
 */

const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

puppeteer.use(StealthPlugin());

// ============================================================================
// 配置
// ============================================================================

const CONFIG_PATH = path.join(__dirname, 'config.json');
let CONFIG;
try { CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); }
catch (e) { console.error('无法读取 config.json'); process.exit(1); }

// ============================================================================
// 日志系统
// ============================================================================

const LOG_PATH = path.join(__dirname, 'log.txt');
function log(level, message) {
  const ts = new Date().toLocaleString('zh-CN', {
    year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false
  });
  const line = `[${ts}] [${level}] ${message}`;
  console.log(line);
  try { fs.appendFileSync(LOG_PATH, line + '\n', 'utf-8'); } catch (_) {}
}
const logger = {
  info: m => log('INFO', m), warn: m => log('WARN', m),
  error: m => log('ERROR', m), success: m => log('SUCCESS', m),
  debug: m => log('DEBUG', m),
};

// ============================================================================
// 工具函数
// ============================================================================

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function randFloat(min, max) { return parseFloat((Math.random() * (max - min) + min).toFixed(2)); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function randomDelay(minMs, maxMs) { return sleep(randInt(minMs, maxMs || minMs * 1.5)); }
function waitForEnter(promptMsg) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => { rl.question(promptMsg, () => { rl.close(); resolve(); }); });
}

// ============================================================================
// 状态管理
// ============================================================================

const STATE_PATH = path.join(__dirname, 'state.json');
const COOKIE_PATH = path.join(__dirname, 'cookies.json');

let GLOBAL_STATE = {
  completedKnowledgeIds: [],
  lastCheckpoint: null,
  browserWSEndpoint: null,
};

function loadState() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      const loaded = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
      // 合并默认值，兼容旧格式
      GLOBAL_STATE = {
        completedKnowledgeIds: loaded.completedKnowledgeIds || loaded.completedCourses || [],
        lastCheckpoint: loaded.lastCheckpoint || null,
        browserWSEndpoint: loaded.browserWSEndpoint || null,
      };
      logger.info(`已加载断点：已完成 ${GLOBAL_STATE.completedKnowledgeIds.length} 个知识单元`);
    }
  } catch (_) { logger.warn('状态文件损坏，从头开始'); }
}

function saveState() {
  GLOBAL_STATE.lastCheckpoint = new Date().toISOString();
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(GLOBAL_STATE, null, 2), 'utf-8'); } catch (_) {}
}

async function saveCookies(page) {
  try {
    const cookies = await page.cookies();
    fs.writeFileSync(COOKIE_PATH, JSON.stringify(cookies, null, 2), 'utf-8');
    logger.info(`已保存 ${cookies.length} 个 Cookie`);
  } catch (e) { logger.warn(`Cookie 保存失败：${e.message}`); }
}

async function loadCookies(page) {
  try {
    if (!fs.existsSync(COOKIE_PATH)) return false;
    const cookies = JSON.parse(fs.readFileSync(COOKIE_PATH, 'utf-8'));
    if (cookies.length === 0) return false;
    await page.setCookie(...cookies);
    logger.info(`已加载 ${cookies.length} 个 Cookie`);
    return true;
  } catch (e) { logger.warn(`Cookie 加载失败：${e.message}`); return false; }
}

// ============================================================================
// 浏览器初始化
// ============================================================================

let browser = null;

async function launchBrowser() {
  logger.info('启动浏览器...');
  const userDataDir = path.join(__dirname, '.browser-profile');
  const launchArgs = {
    headless: CONFIG.browser.headless ? 'new' : false,
    userDataDir: userDataDir,
    args: [
      '--no-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-infobars',
      '--window-size=1366,768',
    ],
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: { width: CONFIG.browser.width || 1366, height: CONFIG.browser.height || 768 },
  };

  if (CONFIG.browser.useEdgeProfile) {
    logger.info('使用 Edge 用户配置...');
    launchArgs.executablePath = process.platform === 'win32'
      ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      : '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    launchArgs.userDataDir = process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data')
      : path.join(os.homedir(), 'Library', 'Application Support', 'Microsoft Edge');
    launchArgs.args.push('--remote-debugging-port=0');
  }

  browser = await puppeteer.launch(launchArgs);
  GLOBAL_STATE.browserWSEndpoint = browser.wsEndpoint();
  logger.success('浏览器启动成功');
  return browser;
}

async function createPage() {
  const page = await browser.newPage();
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
  await page.setUserAgent(ua);
  await page.setExtraHTTPHeaders({
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  });

  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.chrome = { runtime: {}, loadTimes() {}, csi() {}, app: {} };
    const origQuery = window.navigator.permissions.query;
    window.navigator.permissions.query = p => p.name === 'notifications'
      ? Promise.resolve({ state: Notification.permission }) : origQuery(p);
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
  });

  return page;
}

// ============================================================================
// 登录模块（保持原有逻辑，已验证可用）
// ============================================================================

async function isLoginRequired(page) {
  const url = page.url();
  if (url.includes('passport') || url.includes('/login') || url.includes('signin')) return true;
  const hasPwd = await page.evaluate(() => document.querySelectorAll('input[type="password"]').length > 0);
  return hasPwd;
}

async function saveCaptcha(page) {
  const captchaDir = path.join(__dirname, 'captcha');
  if (!fs.existsSync(captchaDir)) fs.mkdirSync(captchaDir, { recursive: true });
  const captchaPath = path.join(captchaDir, `captcha_${Date.now()}.png`);

  const selectors = ['img[src*="captcha"]', 'img[src*="verify"]', 'img[src*="code"]',
    'img[class*="captcha"]', '.captcha img', '#captchaImg', '#verifyImg'];
  for (const sel of selectors) {
    const el = await page.$(sel);
    if (el) { await el.screenshot({ path: captchaPath }); logger.info(`验证码: ${captchaPath}`); return captchaPath; }
  }
  logger.warn('无法定位验证码，保存整页截图');
  await page.screenshot({ path: captchaPath, fullPage: false });
  return captchaPath;
}

async function fillLoginForm(page, username, password) {
  logger.info('定位登录表单...');

  // 第1步：切换到手机号 Tab
  logger.info('切换手机号登录 Tab...');
  await page.evaluate(() => {
    const phoneTab = document.querySelector('.phoneMumber-list');
    if (phoneTab) { phoneTab.click(); return; }
    const tabs = document.querySelectorAll('[class*="switch-nav"] > *, .switch-nav-wrap > *');
    for (const t of tabs) { if ((t.innerText || '').trim() === '手机号') { t.click(); return; } }
  });
  await randomDelay(500, 1000);

  // 第2步：填写用户名
  const userSels = ['#lUsername', 'input[name="username"]', 'input[name="mobile"]', 'input[name="phone"]', '#username'];
  let filled = false;
  for (const sel of userSels) {
    try {
      await page.waitForSelector(sel, { timeout: 3000 });
      await page.evaluate(s => { const el = document.querySelector(s); if (el) el.value = ''; }, sel);
      await page.click(sel, { delay: randInt(50, 150) });
      await page.type(sel, username, { delay: randInt(80, 200) });
      logger.info(`用户名已填写 (${sel})`);
      filled = true; break;
    } catch (_) {}
  }
  if (!filled) { logger.warn('无法定位用户名输入框'); return false; }
  await randomDelay(500, 1500);

  // 第3步：填写密码
  const pwdSels = ['input[type="password"]:not([style*="display: none"]):not([hidden])', 'input[type="password"]', '#clPassword', '#password'];
  filled = false;
  for (const sel of pwdSels) {
    try {
      const el = await page.$(sel);
      if (el) {
        const box = await el.boundingBox();
        if (!box) continue;
        await el.click({ delay: randInt(50, 150) });
        await el.evaluate(node => { node.value = ''; });
        await el.type(password, { delay: randInt(80, 200) });
        logger.info(`密码已填写 (${sel})`);
        filled = true; break;
      }
    } catch (_) {}
  }
  if (!filled) { logger.warn('无法定位密码输入框'); return false; }
  return true;
}

async function clickLoginButton(page) {
  const btnSels = ['.wall-sub-btn', 'button[class*="submit"]', 'button[class*="login"]', '#loginBtn',
    'button:has-text("登录")', '[class*="login-btn"]'];
  for (const sel of btnSels) {
    try {
      const btn = await page.$(sel);
      if (btn) {
        const box = await btn.boundingBox();
        if (box) { await btn.click(); logger.info(`已点击登录按钮 (${sel})`); return true; }
      }
    } catch (_) {}
  }
  logger.warn('未找到登录按钮');
  return false;
}

async function loginFlow(page) {
  logger.info('========== 登录流程 ==========');

  // 先导航到课程页，看是否需要登录
  await page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(3000);

  // 尝试加载 Cookie
  const hasCookies = await loadCookies(page);
  if (hasCookies) {
    await page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(3000);
    if (!(await isLoginRequired(page))) {
      logger.success('Cookie 有效，已跳过登录');
      return true;
    }
    logger.info('Cookie 已过期，重新登录...');
  }

  // 导航到登录页
  await page.goto('https://passport.zhihuishu.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(3000);

  // 读取凭据
  let username = CONFIG.credentials.username;
  let password = CONFIG.credentials.password;
  if (!username) {
    username = await new Promise(resolve => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question('请输入手机号：', ans => { rl.close(); resolve(ans.trim()); });
    });
    password = await new Promise(resolve => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question('请输入密码：', ans => { rl.close(); resolve(ans.trim()); });
    });
  }

  // 填写表单
  const formFilled = await fillLoginForm(page, username, password);
  if (!formFilled) { return false; }
  await randomDelay(500, 1000);

  // 保存验证码
  await saveCaptcha(page);

  // 点击登录
  await clickLoginButton(page);

  // 等待用户完成验证码
  console.log('\n========================================');
  console.log('  请查看 captcha/ 目录中的验证码图片');
  console.log('  手动完成滑块验证后，按 Enter 继续');
  console.log('========================================\n');
  await waitForEnter('按 Enter 继续...');

  // 等待登录完成（最多轮询3分钟）
  logger.info('等待登录完成...');
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    try {
      const status = await page.evaluate(() => ({ url: location.href, title: document.title }));
      const onLogin = status.url.includes('passport') || status.url.includes('/login');
      if (!onLogin && (status.url.includes('zhihuishu.com') && !status.url.includes('passport'))) {
        logger.success('登录成功！');
        await saveCookies(page);
        return true;
      }
      if (i % 10 === 0) logger.info(`等待中... (${i * 2}s) URL: ${status.url.substring(0, 80)}`);
    } catch (e) {
      if (e.message.includes('Execution context was destroyed')) { await sleep(2000); continue; }
      throw e;
    }
  }
  logger.error('登录超时');
  return false;
}

// ============================================================================
// 第七部分：课程列表抓取（基于实际DOM）
// ============================================================================

async function fetchCourseList(page) {
  logger.info('========== 抓取课程列表 ==========');

  // 确保在课程目录页
  if (!page.url().includes('knowledgeStudy')) {
    logger.info('导航到课程目录...');
    await page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(4000);
  }

  // 等 Element UI 渲染
  await page.waitForSelector('.item-content', { timeout: 15000 }).catch(() => {
    logger.warn('未找到 .item-content 元素');
  });
  await sleep(2000);

  const courses = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('.item-content')).map(el => {
      const progressEl = el.querySelector('.el-progress');
      return {
        knowledgeId: el.getAttribute('knowledgeid') || '',
        title: el.querySelector('.item-title')?.textContent?.trim() || '',
        progress: parseInt(progressEl?.getAttribute('aria-valuenow') || '0'),
        progressText: el.querySelector('.el-progress__text')?.textContent?.trim() || '',
      };
    });
  });

  logger.info(`找到 ${courses.length} 个知识单元`);

  // 统计
  const done = courses.filter(c => c.progress >= 100).length;
  const inProgress = courses.filter(c => c.progress > 0 && c.progress < 100).length;
  const untouched = courses.filter(c => c.progress === 0).length;
  logger.info(`  已完成: ${done}, 进行中: ${inProgress}, 未开始: ${untouched}`);

  return courses;
}

// ============================================================================
// 第八部分：学习页资源处理
// ============================================================================

/**
 * 导航到指定知识单元的学习页
 * 优先通过点击目录项导航（与用户实际操作一致，触发SPA路由）
 */
async function navigateToLearnPage(page, knowledgeId) {
  const currentUrl = page.url();

  // 如果在课程目录页，通过点击导航（更可靠的SPA导航方式）
  if (currentUrl.includes('knowledgeStudy') || currentUrl.includes('singleCourse')) {
    logger.info(`点击课程项 knowledgeId=${knowledgeId}`);
    // 先确保页面元素已加载
    try { await page.waitForSelector('.item-content', { timeout: 5000 }); } catch (_) {}

    const clicked = await page.evaluate((kid) => {
      const el = document.querySelector(`.item-content[knowledgeid="${kid}"]`);
      if (el) { el.click(); return true; }
      return false;
    }, knowledgeId);

    if (clicked) {
      // 等待SPA导航完成（URL变更为 learnPage）
      for (let i = 0; i < 15; i++) {
        await sleep(500);
        const url = page.url();
        if (url.includes('/learnPage/')) { logger.info(`已导航: ${url}`); break; }
      }
      await sleep(2000); // 等资源卡片渲染
      return page.url().includes('/learnPage/');
    }
  }

  // 如果已经在学习页或点击失败，尝试直接URL导航
  let courseId, studentId;
  const learnMatch = currentUrl.match(/\/learnPage\/(\d+)\/(\d+)\/(\d+)/);
  if (learnMatch) {
    courseId = learnMatch[1];
    studentId = learnMatch[3]; // learnPage/{courseId}/{knowledgeId}/{studentId}
  } else {
    const catMatch = currentUrl.match(/knowledgeStudy\/(\d+)\/(\d+)/);
    if (catMatch) {
      courseId = catMatch[1];
      studentId = catMatch[2]; // knowledgeStudy/{courseId}/{studentId}
    }
  }

  if (courseId && studentId) {
    const learnUrl = `https://ai-smart-course-student-pro.zhihuishu.com/learnPage/${courseId}/${knowledgeId}/${studentId}`;
    logger.info(`直接导航: ${learnUrl}`);
    try {
      await page.goto(learnUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (e) {
      logger.warn(`导航超时: ${e.message}`);
    }
    await sleep(3000);
    return page.url().includes('/learnPage/');
  }

  logger.error('无法构造学习页URL');
  return false;
}

/**
 * 获取当前学习页面的资源卡片列表
 * 只返回"必学资源"部分的卡片
 */
async function getResourceCards(page) {
  return await page.evaluate(() => {
    // 找到"必学资源"section
    const sections = document.querySelectorAll('.resources-section');
    let requiredSection = null;
    for (const section of sections) {
      const title = section.querySelector('.resources-detail-title')?.textContent?.trim() || '';
      if (title.includes('必学')) { requiredSection = section; break; }
    }

    // 如果找不到独立的必学section，尝试查找所有资源卡片（可能都在一个区域）
    const container = requiredSection || document;

    return Array.from(container.querySelectorAll('.basic-info-video-card-container'))
      .filter(c => c.offsetParent)
      .map(c => {
        const text = (c.innerText || '').trim();
        const lines = text.split('\n').filter(Boolean);
        const titleEl = c.querySelector('.video-title');
        const title = (titleEl?.textContent || lines[0] || '').trim().substring(0, 100);
        return {
          title,
          fullText: text.substring(0, 200),
          isCompleted: text.includes('已完成'),
          isMp4: text.includes('.mp4'),
          isPpt: text.includes('.pptx') || (/\d+页/.test(text) && !text.includes('.mp4')),
          isDoc: /\d+页/.test(text) || text.includes('.pdf') || text.includes('.pptx'),
          duration: (text.match(/(\d{2}:\d{2}:\d{2})/) || [])[1] || '',
          isActive: c.classList.contains('active'),
          progressText: (text.match(/(\d+%)/) || [])[1] || '',
          progress: (() => {
            const m = text.match(/(\d+)%/);
            return m ? parseInt(m[1]) : 0;
          })(),
        };
      });
  });
}

/**
 * 点击侧边栏的知识单元来切换资源
 */
async function clickSidebarUnit(page, knowledgeTitle) {
  return await page.evaluate((title) => {
    const items = document.querySelectorAll('.section-item-collapse-info');
    for (const item of items) {
      if (!item.offsetParent) continue;
      const t = item.querySelector('.section-item-collapse-title')?.textContent?.trim() || '';
      if (t === title && !item.classList.contains('active')) {
        const titleEl = item.querySelector('.section-item-collapse-title');
        if (titleEl) { titleEl.click(); return true; }
      }
    }
    return false;
  }, knowledgeTitle);
}

/**
 * 等待视频元素出现并返回其状态
 */
async function waitForVideoElement(page, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = await page.evaluate(() => {
      const v = document.querySelector('video');
      if (!v) return null;
      return { src: v.src, duration: v.duration, readyState: v.readyState, paused: v.paused };
    });
    if (status && status.src && status.readyState >= 2) return status;
    await sleep(1000);
  }
  return null;
}

/**
 * 检测当前资源类型
 */
async function detectContentType(page) {
  return await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v && v.src && v.readyState >= 1) return 'video';
    if (document.querySelector('.ppt-preview-box, .ppt-preview-container')) return 'ppt';
    if (document.querySelector('[class*="reading"], [class*="document"], [class*="article"]')) return 'reading';
    return 'unknown';
  });
}

// ============================================================================
// 第九部分：视频播放与文档处理
// ============================================================================

/**
 * 播放视频资源（1x速度，静音）
 */
async function playVideoResource(page) {
  logger.info('----- 视频播放 -----');

  // 等待视频加载
  const videoInfo = await waitForVideoElement(page, 15000);
  if (!videoInfo) {
    logger.warn('等待视频超时');
    return { success: false, reason: 'video_timeout' };
  }
  logger.info(`视频就绪: duration=${Math.round(videoInfo.duration)}s`);

  // 静音
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.muted = true;
  });
  logger.info('已静音');

  // 保持 1x 速度（用户要求不倍速播放）
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.playbackRate = 1.0;
  });
  logger.info('播放速度: 1x');

  // 确保播放
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v && v.paused) v.play().catch(() => {});
  });
  await sleep(2000);

  // 获取时长
  const duration = await page.evaluate(() => {
    const v = document.querySelector('video');
    return v ? v.duration : 0;
  });

  // 鼠标晃动定时器
  const wiggleInterval = setInterval(async () => {
    try {
      if (Math.random() < CONFIG.behavior.mouseWiggleProbability) {
        const rect = await page.evaluate(() => {
          const bar = document.querySelector('.video-progress, [class*="progress-bar"], [class*="slider"]');
          if (!bar) return null;
          const r = bar.getBoundingClientRect();
          return { x: r.x + r.width * Math.random(), y: r.y + r.height / 2 };
        });
        if (rect) await page.mouse.move(rect.x, rect.y);
      }
    } catch (_) {}
  }, randInt(15000, 45000));

  // 等待视频结束
  const result = await waitForVideoEnd(page, duration);

  clearInterval(wiggleInterval);

  return result;
}

async function waitForVideoEnd(page, estimatedDuration) {
  const checkInterval = 5000;
  const maxWaitMs = Math.max((estimatedDuration / (CONFIG.behavior.minSpeed || 1.0)) * 1000 * 2, 600000);
  const startTime = Date.now();
  let lastTime = 0;
  let stuckCount = 0;
  let endedConfirmed = 0;

  logger.info(`监控播放中 (最长 ${Math.round(maxWaitMs / 1000)}s)...`);

  return new Promise(resolve => {
    const timer = setInterval(async () => {
      try {
        const status = await page.evaluate(() => {
          const v = document.querySelector('video');
          if (!v) return { exists: false };
          return { exists: true, ended: v.ended, paused: v.paused, currentTime: v.currentTime, duration: v.duration };
        });

        if (!status.exists) { clearInterval(timer); resolve({ success: true, reason: 'no_video' }); return; }

        // 确认视频已结束（连续两次检测到ended，避免误判）
        if (status.ended) {
          endedConfirmed++;
          if (endedConfirmed >= 2) {
            clearInterval(timer);
            logger.success('视频播放完毕');
            resolve({ success: true, reason: 'ended' });
            return;
          }
        } else { endedConfirmed = 0; }

        // 检测是否卡住（暂停且进度不变）
        if (status.paused && Math.abs(status.currentTime - lastTime) < 0.5 && !status.ended) {
          stuckCount++;
          if (stuckCount > 5) {
            clearInterval(timer);
            logger.warn('视频卡住');
            resolve({ success: false, reason: 'stuck', currentTime: status.currentTime });
            return;
          }
        } else { stuckCount = 0; }
        lastTime = status.currentTime;

        if (Date.now() - startTime > maxWaitMs) {
          clearInterval(timer);
          logger.warn('播放超时');
          resolve({ success: false, reason: 'timeout', currentTime: status.currentTime });
          return;
        }

        // 定期打印进度
        const elapsed = (Date.now() - startTime) / 1000;
        if (Math.floor(elapsed / 30) !== Math.floor((elapsed - 5) / 30)) {
          const pct = status.duration > 0 ? Math.round(status.currentTime / status.duration * 100) : 0;
          logger.info(`进度: ${pct}% (${Math.round(status.currentTime)}s/${Math.round(status.duration)}s)`);
        }
      } catch (e) {
        clearInterval(timer);
        resolve({ success: false, reason: 'error', error: e.message });
      }
    }, checkInterval);
  });
}

/**
 * 处理PPT/文档资源（自动翻页）
 */
async function handleDocumentResource(page) {
  logger.info('----- 文档阅读 -----');

  // 获取总页数
  const pageInfo = await page.evaluate(() => {
    const el = document.querySelector('.ppt-content-container, [class*="page-count"], [class*="page-num"]');
    if (el) {
      const text = el.innerText || '';
      const match = text.match(/(\d+)\s*\/\s*(\d+)/);
      if (match) return { current: parseInt(match[1]), total: parseInt(match[2]) };
    }
    return { current: 0, total: 0 };
  });

  if (pageInfo.total > 0) {
    logger.info(`PPT 共 ${pageInfo.total} 页，当前第 ${pageInfo.current} 页`);
  } else {
    logger.info('PPT 文档，将逐页浏览');
  }

  const maxPages = pageInfo.total || 30;
  const readDelay = randInt(3000, 8000); // 每页停留3-8秒

  for (let i = pageInfo.current; i < maxPages; i++) {
    // 模拟阅读：滚动或点击翻页
    await page.evaluate(() => {
      // 尝试点击下一页按钮
      const nextBtn = document.querySelector('[class*="next"], [class*="arrow-right"], [class*="right-arrow"]');
      if (nextBtn && nextBtn.offsetParent) { nextBtn.click(); return; }
      // fallback: 点击文档区域翻页
      const container = document.querySelector('.ppt-preview-container, .ppt-container-inner');
      if (container) { container.click(); return; }
      // 最后：滚动
      window.scrollBy(0, 300);
    });

    await sleep(readDelay);

    // 每5页检查一次是否已完成
    if (i % 5 === 0) {
      const isComplete = await page.evaluate(() => {
        const cards = document.querySelectorAll('.basic-info-video-card-container');
        for (const c of cards) {
          if (c.classList.contains('active') && (c.innerText || '').includes('已完成')) return true;
        }
        return false;
      });
      if (isComplete) { logger.info('文档已标记为完成'); break; }
    }
  }

  logger.success('文档阅读完成');
  return { success: true, reason: 'document_done' };
}

// ============================================================================
// 第十部分：弹窗处理（MutationObserver）
// ============================================================================

async function injectPopupObserver(page) {
  await page.evaluate(() => {
    if (window.__zhihuishuPopupObserver) return;

    function handleQuiz(container) {
      const options = container.querySelectorAll('input[type="radio"], [class*="option"], label');
      if (options.length === 0) return false;
      // 选最长的
      let best = null, bestLen = 0;
      options.forEach(opt => {
        const t = (opt.innerText || '').trim();
        if (t.length > bestLen) { bestLen = t.length; best = opt; }
      });
      if (best) {
        const radio = best.querySelector('input[type="radio"]') || best.closest('label')?.querySelector('input[type="radio"]');
        if (radio) radio.click(); else best.click();
      }
      setTimeout(() => {
        const btn = container.querySelector('button[class*="submit"], button[class*="confirm"]');
        if (btn) btn.click();
      }, randInt(500, 1500));
      return true;
    }

    function handleConfirm(container) {
      const btns = container.querySelectorAll('button, a, [class*="btn"], [role="button"]');
      const keywords = ['继续', '确定', '知道了', '好的', '关闭', '继续观看', 'confirm', 'ok'];
      for (const btn of btns) {
        const t = (btn.innerText || '').trim().toLowerCase();
        for (const kw of keywords) { if (t.includes(kw)) { btn.click(); return true; } }
      }
      if (btns.length > 0) { btns[btns.length - 1].click(); return true; }
      return false;
    }

    function processPopup(el) {
      const text = (el.innerText || '');
      if (text.includes('radio') || text.includes('单选') || text.includes('题目') || text.includes('选择')) {
        return handleQuiz(el);
      }
      return handleConfirm(el);
    }

    function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

    const observer = new MutationObserver(mutations => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          const el = node;
          // 检查是否是弹窗
          const cls = (el.className || '') + '';
          if (/dialog|modal|popup|confirm|alert/.test(cls) ||
              el.getAttribute('role') === 'dialog') {
            setTimeout(() => processPopup(el), randInt(1000, 3000));
          }
          // 检查子树中的弹窗
          const popups = el.querySelectorAll?.('[class*="dialog"], [class*="modal"], [class*="popup"], [role="dialog"]');
          if (popups) popups.forEach(p => {
            if (p.offsetParent) setTimeout(() => processPopup(p), randInt(1000, 3000));
          });
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    window.__zhihuishuPopupObserver = observer;
  });
}

// ============================================================================
// 第十一部分：健康监控
// ============================================================================

function startHealthMonitor(page, onNeedRecovery) {
  const intervalMs = CONFIG.behavior.healthCheckIntervalSec * 1000;
  let lastTime = 0;

  const timer = setInterval(async () => {
    try {
      const status = await page.evaluate(() => {
        const v = document.querySelector('video');
        if (!v) return { hasVideo: false };
        return { hasVideo: true, currentTime: v.currentTime, paused: v.paused, ended: v.ended, duration: v.duration };
      });

      if (status.hasVideo) {
        if (status.ended) return; // 正常结束
        const elapsed = status.currentTime - lastTime;
        if (status.paused && elapsed < 0.5 && lastTime > 0) {
          logger.warn(`健康检查：视频可能卡住 (currentTime=${Math.round(status.currentTime)}s)`);
        }
        lastTime = status.currentTime;
      }
    } catch (e) {
      logger.error(`健康检查异常: ${e.message}`);
      if (onNeedRecovery) onNeedRecovery();
    }
  }, intervalMs);

  return timer;
}

// ============================================================================
// 第十二部分：主控流程
// ============================================================================

/**
 * 处理单个知识单元（含所有资源）
 */
async function processKnowledgeUnit(page, course, index, total) {
  logger.info(`\n========== [${index + 1}/${total}] ${course.title} (progress=${course.progress}%) ==========`);

  if (GLOBAL_STATE.completedKnowledgeIds.includes(course.knowledgeId)) {
    logger.info('已在断点中标记为完成，跳过');
    return { success: true, skipped: true };
  }

  // 导航到学习页
  const navOk = await navigateToLearnPage(page, course.knowledgeId);
  if (!navOk) return { success: false, reason: 'nav_failed' };

  // 注入弹窗监听
  await injectPopupObserver(page);

  // 获取资源卡片
  let resources = await getResourceCards(page);
  logger.info(`找到 ${resources.length} 个资源卡片`);
  resources.forEach((r, i) => {
    const flags = [r.isMp4 ? '[MP4]' : '', r.isPpt ? '[PPT]' : '', r.isDoc ? '[DOC]' : '',
      r.isCompleted ? '[已完成]' : '', r.isActive ? '[活跃]' : ''].filter(Boolean).join(' ');
    console.log(`  [${i}] ${flags} "${r.title}"`);
  });

  // 如果当前单元资源全完成但进度<100%，切换到未完成的新单元
  if (resources.length === 0 || resources.every(r => r.isCompleted)) {
    logger.info('当前单元必学资源全完成，寻找未开始的知识单元...');
    const clicked = await page.evaluate(() => {
      const items = document.querySelectorAll('.section-item-collapse-info');
      for (const item of items) {
        if (!item.offsetParent) continue;
        const text = (item.innerText || '').trim();
        if (/必学\s*0\//.test(text)) {
          const titleEl = item.querySelector('.section-item-collapse-title');
          if (titleEl) { titleEl.click(); return true; }
        }
      }
      return false;
    });
    if (clicked) {
      await sleep(4000);
      resources = await getResourceCards(page);
      logger.info(`切换后: ${resources.length} 个资源`);
    } else {
      logger.info('该模块所有必学资源已完成');
      // 标记为已完成（必学资源已全部完成，无需再处理）
      GLOBAL_STATE.completedKnowledgeIds.push(course.knowledgeId);
      saveState();
      // 返回目录
      try { await page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }); await sleep(2000); } catch (_) {}
      return { success: true, reason: 'all_required_done' };
    }
  }

  if (resources.length === 0) {
    logger.warn('没有可用的资源卡片');
    return { success: false, reason: 'no_resources' };
  }

  // 逐个处理未完成的资源
  let anySuccess = false;
  for (const resource of resources) {
    // 跳过已完成的或已有播放进度的
    if (resource.isCompleted) {
      logger.info(`跳过已完成: ${resource.title}`);
      continue;
    }
    if (resource.progress > 0) {
      logger.info(`跳过已播放(${resource.progress}%): ${resource.title}`);
      continue;
    }

    logger.info(`\n--- 处理资源: ${resource.title} ---`);

    // 点击资源卡片
    const clicked = await page.evaluate(title => {
      const cards = document.querySelectorAll('.basic-info-video-card-container');
      for (const c of cards) {
        if (c.offsetParent && (c.innerText || '').includes(title.substring(0, 15))) {
          c.click(); return true;
        }
      }
      return false;
    }, resource.title);

    if (!clicked) { logger.warn('无法点击资源卡片'); continue; }

    await sleep(5000);

    // 检测内容类型并处理
    const contentType = await detectContentType(page);
    logger.info(`内容类型: ${contentType}`);

    let result;
    if (contentType === 'video' || resource.isMp4) {
      result = await playVideoResource(page);
    } else if (contentType === 'ppt' || resource.isPpt || resource.isDoc) {
      result = await handleDocumentResource(page);
    } else {
      // 未知类型：尝试等待几秒再检测
      await sleep(5000);
      const retryType = await detectContentType(page);
      if (retryType === 'video') {
        result = await playVideoResource(page);
      } else if (retryType === 'ppt') {
        result = await handleDocumentResource(page);
      } else {
        logger.warn(`无法确定内容类型，跳过: ${resource.title}`);
        continue;
      }
    }

    if (result && result.success) {
      anySuccess = true;
      logger.success(`资源完成: ${resource.title}`);
    } else {
      logger.warn(`资源处理未完全成功: ${resource.title} reason=${result?.reason}`);
    }

    // 每处理完一个资源短暂休息
    await randomDelay(1000, 3000);
  }

  // 标记知识单元为完成
  if (anySuccess || resources.every(r => r.isCompleted)) {
    GLOBAL_STATE.completedKnowledgeIds.push(course.knowledgeId);
    saveState();
    logger.success(`知识单元完成: ${course.title}`);
  }

  // 回到课程目录页，为下一个知识单元做准备
  // 返回课程目录
  if (!page.url().includes('knowledgeStudy')) {
    logger.info('返回课程目录...');
    try {
      await Promise.race([
        page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }),
        sleep(15000)
      ]);
    } catch (_) {}
    await sleep(2000);
  }

  return { success: true };
}

async function main() {
  logger.info('');
  logger.info('╔══════════════════════════════════════╗');
  logger.info('║  智慧树自动观看脚本 v2.0             ║');
  logger.info('╚══════════════════════════════════════╝');
  logger.info('');

  const args = process.argv.slice(2);
  const loginOnly = args.includes('--login-only');
  const resumeMode = args.includes('--resume');

  loadState();

  // 启动浏览器
  try { await launchBrowser(); }
  catch (e) {
    logger.error(`浏览器启动失败：${e.message}`);
    logger.info('运行: npx puppeteer browsers install chrome');
    process.exit(1);
  }

  const page = await createPage();

  // 登录
  const loginOk = await loginFlow(page);
  if (!loginOk) { logger.error('登录失败'); await browser.close(); process.exit(1); }

  if (loginOnly) { logger.success('登录完成'); await browser.close(); process.exit(0); }

  // 导航到课程目录
  logger.info('导航到课程目录...');
  await page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4000);

  // 抓取课程列表
  const courses = await fetchCourseList(page);
  if (courses.length === 0) {
    logger.error('未找到课程，请检查 Cookie 是否过期');
    await browser.close(); process.exit(1);
  }

  // 筛选未完成的课程
  const pending = courses.filter(c => c.progress < 100);
  logger.info(`\n待处理: ${pending.length} 个知识单元`);

  if (pending.length === 0) { logger.success('全部已完成！'); await browser.close(); process.exit(0); }

  // 逐知识单元处理
  let successCount = 0, failCount = 0;
  for (let i = 0; i < pending.length; i++) {
    if (resumeMode && GLOBAL_STATE.completedKnowledgeIds.includes(pending[i].knowledgeId)) {
      logger.info(`[${i + 1}/${pending.length}] 跳过(已完成): ${pending[i].title}`);
      continue;
    }

    try {
      const result = await processKnowledgeUnit(page, pending[i], i, pending.length);
      if (result.success) {
        if (!result.skipped) successCount++;
      } else { failCount++; logger.error(`失败: ${pending[i].title} - ${result.reason}`); }
    } catch (e) {
      failCount++;
      logger.error(`异常: ${pending[i].title} - ${e.message}`);
      // 尝试恢复
      try {
        await page.goto(CONFIG.course.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(4000);
      } catch (_) {}
    }
  }

  logger.info(`\n========== 完成 ==========`);
  logger.info(`成功: ${successCount}, 失败: ${failCount}, 总计: ${pending.length}`);

  await browser.close();
}

// 进程退出处理
process.on('SIGINT', async () => {
  logger.warn('收到中断信号，保存状态...');
  saveState();
  if (browser) await browser.close();
  process.exit(0);
});

process.on('uncaughtException', async (err) => {
  logger.error(`未捕获异常: ${err.message}`);
  saveState();
  if (browser) await browser.close();
  process.exit(1);
});

main();
