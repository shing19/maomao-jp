// CI 第 1 步：语法与静态检查。只看 git 跟踪的文件（PR 里会进仓库的内容）。
// - JS/MJS：node --check；Python：py_compile
// - 视频/大文件：禁止提交视频，单文件不得超过 MAX_BYTES
// - 隐私：本机绝对路径、常见 token/私钥特征
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const MAX_BYTES = 2 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|mkv|mov|webm|avi|m4v|ts|flv|wmv|m2ts|mts)$/i;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|woff2?)$/i;
const PRIVACY = [
  ['macOS 本机路径', /\/Users\/[A-Za-z0-9._-]+\//],
  ['Linux 本机路径', /\/home\/(?!orca-dev\/workspace\/)[a-z][a-z0-9._-]*\//], // 生产机开发容器的公开部署路径除外（tools/deploy/maomao-preview.json）
  ['Windows 本机路径', /[A-Za-z]:\\Users\\/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['OpenAI/Anthropic 类 API key', /\bsk-(ant-)?[A-Za-z0-9_-]{24,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['私钥', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

// 前端危险汇点：自带 Router 的 Key 在 localStorage 里，connect-src 又放行了 https:，任何一处 XSS 都等于把 Key 静默外发。
// 所以 public/ 下的脚本一律不许出现能把字符串当 HTML / 脚本执行的 API（要渲染富文本时先改这条规则并过评审）。
const SINKS = [['innerHTML', /\.innerHTML\b/], ['outerHTML', /\.outerHTML\b/], ['insertAdjacentHTML', /insertAdjacentHTML\s*\(/], ['document.write', /document\.write(ln)?\s*\(/], ['eval', /\beval\s*\(/], ['new Function', /new\s+Function\s*\(/], ['setTimeout/Interval 字符串', /set(Timeout|Interval)\s*\(\s*['"`]/], ['javascript: URL', /javascript:/i], ['内联事件属性', /\son(click|load|error|mouseover)\s*=\s*["']/i]];

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const errors = [];
let js = 0, py = 0;
for (const f of files) {
  if (!fs.existsSync(f)) continue; // 已在工作区删除但未提交
  const size = fs.statSync(f).size;
  if (VIDEO_EXT.test(f)) errors.push(`视频文件不得提交：${f}`);
  if (size > MAX_BYTES) errors.push(`文件过大（${(size / 1048576).toFixed(1)} MB > ${MAX_BYTES / 1048576} MB）：${f}`);
  if (/\.(m?js|cjs)$/.test(f)) {
    js++;
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
    catch (e) { errors.push(`JS 语法错误：${f}\n${String(e.stderr).trim()}`); }
  }
  if (f.endsWith('.py')) {
    py++;
    try { execFileSync(process.env.PYTHON || 'python3', ['-c', 'import os,py_compile,sys,tempfile; py_compile.compile(sys.argv[1], cfile=os.path.join(tempfile.mkdtemp(), "x.pyc"), doraise=True)', f], { stdio: 'pipe' }); }
    catch (e) { errors.push(`Python 语法错误：${f}\n${String(e.stderr).trim()}`); }
  }
  if (BINARY_EXT.test(f) || VIDEO_EXT.test(f) || size > MAX_BYTES) continue;
  const text = fs.readFileSync(f, 'utf8');
  if (/^public\/.*\.(js|html)$/.test(f)) for (const [label, re] of SINKS) {
    const m = re.exec(text);
    if (m) errors.push(`前端危险汇点 ${label}：${f}:${text.slice(0, m.index).split('\n').length}`);
  }
  for (const [label, re] of PRIVACY) {
    const m = re.exec(text);
    if (m) errors.push(`疑似${label}：${f}:${text.slice(0, m.index).split('\n').length}`);
  }
}
console.log(`check-repo: ${files.length} 个跟踪文件，${js} 个 JS 语法检查，${py} 个 Python 语法检查`);
if (errors.length) { console.error(errors.map((e) => '✗ ' + e).join('\n')); process.exit(1); }
console.log('check-repo: OK');
