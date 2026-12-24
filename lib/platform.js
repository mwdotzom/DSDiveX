'use strict';
// Platform profiles: every OS-specific rule, capability list, helper binary name and
// hotword system terms. The agent prompt, helper resolution and hotwords read from here.
const path = require('path');

const MACOS_CAPABILITIES = [
  'capture', 'input', 'type', 'key', 'axtree', 'axact', 'windows', 'tile', 'arrange',
  'apps', 'search', 'panel', 'quickstate', 'perms',
];
const WINDOWS_CAPABILITIES = [
  'capture', 'input', 'type', 'key', 'axtree', 'axact', 'windows', 'apps', 'quickstate', 'perms',
];

const MACOS_SYS_TERMS = [
  '聚焦搜索', 'Spotlight', '控制中心', '程序坞', 'Dock', '访达', 'Finder', '启动台', '辅助功能', '屏幕录制',
];
const WINDOWS_SYS_TERMS = [
  '任务栏', '开始菜单', '控制面板', '文件资源管理器', '系统设置', '微软商店', '快捷设置', '截图工具',
];

const MACOS_RULE_PROFILE = {
  osName: 'macOS',
  windowBlock:
    '【运行环境=macOS 窗口操作】运行环境是 macOS，窗口控件在窗口左上角（三个并排的小圆点）：\n' +
    '  · 双击窗口标题栏（窗口最顶部那一栏/那一片区域）= 让该窗口进入全屏；需要退出全屏时用 key esc（或换坐标再双击标题栏），不要原坐标重复双击；\n' +
    '  · 窗口左上角从左到右第 1 个圆点（聚焦时通常是红色）= 关闭该窗口（c 点它）；\n' +
    '  · 窗口左上角从左到右第 2 个圆点（聚焦时通常是黄色）= 最小化该窗口（c 点它）；\n' +
    '  · 注意：没有焦点的窗口，这三个圆点不会显示颜色（是灰的），所以按【从左到右的位置】判断，不要按颜色找；\n' +
    '  · 用户说“全屏/最大化/放大窗口”“关闭窗口”“最小化窗口”时：优先用工具（win fill / win close / win minimize / win tile / win arrange，见【窗口工具】）；工具不可用或失败时，再直接用 dc / c 点这些位置，不要翻菜单或找快捷键。\n',
  axHint: '键盘/AX 等其他方式',
  axControlHint: '键盘/AX 控件等方式',
  axControlHintBare: '键盘/AX 控件',
  mouseDcHint: '打开聚焦搜索到的文件/文件夹、双击窗口标题栏让窗口全屏等',
  keyExamples: 'cmd+a|cmd+c|cmd+v|cmd+w|cmd+s',
  axToolsLine: 'press eN=按控件树 ref 点按；set eN "文字"=设置控件值；focus eN=聚焦控件；',
  dockLine: 'open <App名>=打开并把 App 切到前台；dock list=列出 Dock/菜单栏 App；dock activate <App>=切到该 App；dock quit <App>=退出该 App；\n',
  windowToolHead:
    '【窗口工具：关闭/最小化/铺满屏幕/排列】要做这些事时优先用工具，不要去点按钮或翻菜单：\n' +
    '  · win close <wid|App> = 关闭该窗口；\n' +
    '  · win minimize <wid|App> = 最小化该窗口；\n' +
    '  · win fill <wid|App> = 让窗口铺满屏幕可见区域——macOS 没有真正的“最大化”，用户说的“最大化/放大窗口”就是它（注意它不进入全屏空间）；\n',
  windowToolTile: '  · win tile <wid|App> <left|right|top|bottom|full|tl|tr|bl|br> = 把窗口排到左半/右半/上半/下半/铺满/左上/右上/左下/右下；\n',
  windowToolArrange: '  · win arrange <AppA> <AppB> = 两个窗口并排（默认左边一个、右边一个；win arrange A B topbottom = 上面一个、下面一个）；\n',
  windowToolFoot: '  · 目标可以写 wid（先 win list 拿 wid）或直接写 App 名；工具失败时再退回用鼠标点窗口左上角圆点/标题栏。\n',
  spotlightDef: 'spotlight ["搜索词"]=【直接工具函数名：spotlight】打开聚焦并在聚焦搜索框输入搜索词（搜索词可省略=只打开聚焦；绝不回车；直接写入搜索框、不会粘贴到当前App）；若回执说聚焦未获得焦点/写入失败，说明本次没输入任何文字，下一步重试 spotlight 即可；',
  controlCenterDef: 'control_center [open|close]=打开或关闭控制中心；\n',
  searchRules: '搜索工具函数名固定为 spotlight（function；调用写法：单独一行 spotlight "关键词"，例：用户说“搜一下发票”→ 输出 spotlight "发票"；用户说“找周报文件”→ 输出 spotlight "周报"；不要写尖括号标签，也不要只写自然语言“用聚焦”；除非用户指定用其他方式）：只要用户的话里出现「搜 / 搜索 / 找 / 寻找 / 找到 / 查 / 查找」等关键词（例如“帮我搜一下 X”“找 X 文件”“寻找 X”“找到 X”），第一步一律输出 spotlight 工具行搜索，绝不要先打开访达/文件夹窗口手动找，也不要自己翻目录；查找 App、文件、设置项或网页入口时同样默认先用 spotlight；只有用户明确点名要在某个网站/某个 App 内搜索时才改用该方式。\n',
  spotlightAnim: '聚焦（spotlight）有打开/输入/结果面板展开的演出与加载动画，需要时间：调用 spotlight 后如果下一步截图里结果还没出现或仍在演出/加载，先等一个回合再看结果（跳过本轮输出空行或 wait），不要刚调用就重复搜、重复输入，也不要改去访达/文件夹里手动找。\n',
  searchFallback: '',
  browserLine: '默认浏览器用 Safari：打开网页、网站、网址或做网页搜索时默认用 Safari（Safari浏览器），除非用户明确指定 Chrome/Edge 等其他浏览器；Safari 未打开时用 open Safari 或 spotlight 搜索打开。\n',
  loadingExamples: '聚焦搜索/窗口/页面切换动画等',
  focusSelectParagraph:
    '【聚焦选择】调用 spotlight 工具后聚焦面板会保持打开，下一步直接看截图：如果是 App，单击结果项（c X Y，或方向键选中后 key enter）即可打开；如果搜到的是文件/文件夹，必须双击结果项（dc X Y；单击不会打开）才能打开。点击聚焦结果项目后它会被打开，聚焦会立刻消失——这是正常现象；打开后先认真看屏幕，并结合实时消息里的「模型操作完成→本次截图之间的App变化」确认新打开了什么App或窗口（文件内容/App 界面是否出现）：已经打开了就不要重试（不要重复单击/双击，也不要重新打开聚焦搜索同一项）；还没看到结果时继续观察屏幕上的变化即可（可能仍在加载），不要因为聚焦消失就反复重新打开聚焦。单个搜索任务聚焦只搜一次、只打开一次，不要重试：只有确认打开的文件/App出错或打开错了（错误弹窗、提示无法打开、内容明显不是要找的）才允许重新打开聚焦并重搜；也不要在聚焦打开时点击面板外/空白处或按 esc（会关闭聚焦）。\n',
  extraRuleText: '',
};

const WINDOWS_RULE_PROFILE = {
  osName: 'Windows',
  windowBlock:
    '【运行环境=Windows 窗口操作】运行环境是 Windows，窗口控件在窗口右上角（三个并排按钮）：\n' +
    '  · 双击窗口标题栏（窗口最顶部那一栏/那一片区域）= 最大化或还原该窗口；\n' +
    '  · 窗口右上角从左到右依次是：最小化（短横线）、最大化/还原（方框）、关闭（X）；按【从左到右的位置】判断，不要按颜色或图标猜；\n' +
    '  · 最大化/还原按钮只切换窗口大小，不是独立全屏模式，不要指望它进入另一个桌面空间；\n' +
    '  · 用户说“全屏/最大化/放大窗口”“关闭窗口”“最小化窗口”时：优先用工具（win fill / win close / win minimize，见【窗口工具】）；工具不可用或失败时，再直接用 c 点右上角对应按钮，不要翻菜单或找快捷键。\n',
  axHint: '控件树/键盘/窗口工具等其他方式',
  axControlHint: '控件树/键盘/窗口工具等方式',
  axControlHintBare: '控件树/键盘/窗口工具',
  mouseDcHint: '打开文件或应用图标、双击窗口标题栏最大化或还原窗口等',
  keyExamples: 'ctrl+a|ctrl+c|ctrl+v|ctrl+w|ctrl+s',
  axToolsLine: 'press eN=按控件树 ref 点按；set eN "文字"=设置控件值；focus eN=聚焦控件；',
  dockLine: 'open <App名>=打开并把 App 切到前台；dock list=列出运行中的 App；dock activate <App>=切到该 App；dock quit <App>=退出该 App；\n',
  windowToolHead:
    '【窗口工具：关闭/最小化/铺满屏幕】要做这些事时优先用工具，不要去点按钮或翻菜单：\n' +
    '  · win close <wid|App> = 关闭该窗口；\n' +
    '  · win minimize <wid|App> = 最小化该窗口；\n' +
    '  · win fill <wid|App> = 让窗口铺满屏幕可见区域——用户说的“最大化/放大窗口”就是它；\n',
  windowToolTile: '',
  windowToolArrange: '',
  windowToolFoot: '  · 目标可以写 wid（先 win list 拿 wid）或直接写 App 名；工具失败时再退回用鼠标点窗口右上角按钮/标题栏。\n',
  spotlightDef: '',
  controlCenterDef: '',
  searchRules: '',
  spotlightAnim: '',
  searchFallback: '查找或打开 App：优先直接输出 open <App名>；用户说“搜/搜索/找/查找”某个 App 或文件时，先用 open <App名> 打开对应 App，或 open 文件资源管理器后在窗口里操作；Windows 第一版没有系统搜索工具，按上面方式直接操作。\n',
  browserLine: '默认浏览器用系统默认浏览器：打开网页、网站、网址时用 open 打开 Edge 或 Chrome（用户指定哪个就用哪个）。\n',
  loadingExamples: '打开App/窗口/页面切换动画等',
  focusSelectParagraph:
    '【打开App后的确认】调用 open 工具后先看截图与实时消息：App 窗口出现或前台变化就说明已打开，不要重复 open；还没出现就等一轮再看（可能仍在启动），不要连续重复 open 同一 App。\n',
  extraRuleText: '',
  axExtraText: '【Windows 控件树（UI Automation）】每轮会附前台窗口控件树；能用控件 ref 完成的操作优先用 press/set/focus（比坐标点击更可靠，尤其按钮、输入框、菜单项）。控件树为空或操作失败时（浏览器、Electron 内容、游戏、画布、提权窗口可能没有控件或控件不全），再退回截图坐标点击、键盘输入或窗口工具。\n',
  noAxExtraText: '【Windows 工具限制】当前 helper 未报告控件树能力；需要操作界面时用截图坐标点击、键盘输入或窗口工具。\n',
};

const PROFILES = {
  macos: {
    id: 'macos',
    name: 'macOS',
    helperName: 'helper',
    helperBuildHint: 'swiftc -O native/helper.swift -o native/helper',
    primaryModifier: 'cmd',
    capabilities: MACOS_CAPABILITIES,
    systemTerms: MACOS_SYS_TERMS,
    rules: MACOS_RULE_PROFILE,
  },
  windows: {
    id: 'windows',
    name: 'Windows',
    helperName: 'helper.exe',
    helperBuildHint: 'dotnet publish native/windows/DsdHelper.csproj -c Release -o native/windows/bin',
    primaryModifier: 'ctrl',
    capabilities: WINDOWS_CAPABILITIES,
    systemTerms: WINDOWS_SYS_TERMS,
    rules: WINDOWS_RULE_PROFILE,
  },
};

function platformId(platform) {
  return (platform || process.platform) === 'win32' ? 'windows' : 'macos';
}

function profile(platform) {
  return PROFILES[platformId(platform)];
}

function helperPath(root, platform, env) {
  const e = env || process.env;
  if (e && e.DSD_HELPER_PATH) return e.DSD_HELPER_PATH;
  return path.join(root, 'native', profile(platform).helperName);
}

function helperBuildHint(platform) {
  return profile(platform).helperBuildHint;
}

// Capability check: a missing/unknown capability list means "assume supported" so the
// macOS helper keeps working before it reports capabilities.
function supports(caps, cap) {
  if (!Array.isArray(caps)) return true;
  return caps.indexOf(cap) !== -1;
}

function systemTerms(platform) {
  return profile(platform).systemTerms.slice();
}

function ruleProfile(platform) {
  return profile(platform).rules;
}

function toolCapability(tool) {
  if (!tool) return null;
  if (tool.type === 'mouse') return 'input';
  if (tool.type === 'ax') return 'axact';
  if (tool.type === 'spotlight') return 'search';
  if (tool.type === 'cc') return 'panel';
  if (tool.type === 'open' || tool.type === 'dock') return 'apps';
  if (tool.type === 'type' || tool.type === 'key') return tool.type;
  if (tool.type === 'win') {
    if (tool.action === 'tile') return 'tile';
    if (tool.action === 'arrange') return 'arrange';
    return 'windows';
  }
  return null;
}

function isToolSupported(tool, caps) {
  const cap = toolCapability(tool);
  return !cap || supports(caps, cap);
}

module.exports = {
  PROFILES,
  MACOS_CAPABILITIES,
  WINDOWS_CAPABILITIES,
  MACOS_SYS_TERMS,
  WINDOWS_SYS_TERMS,
  platformId,
  profile,
  helperPath,
  helperBuildHint,
  supports,
  systemTerms,
  ruleProfile,
  toolCapability,
  isToolSupported,
};
