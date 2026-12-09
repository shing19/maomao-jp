// 前端的唯一配置入口：产品名只在这里写一次，页面标题、品牌位、对话框文案、下载文件名都读它（docs/decisions.md M5a-D1）。
// 价格、点数换算不在这里：它们来自服务端 server/config.json 经 /api/catalog 下发，Shing 定价后只改那一处。
// 经典脚本（非模块）：必须在 app.js 之前加载，所以 index.html 在 <head> 里同步引入它。
window.MAOMAO = Object.freeze({
  productName: '猫猫教室',
  brandSub: '薬屋 ・ 日語',
  workTitle: '藥屋のひとりごと',
  workTitleZh: '药屋少女的呢喃',
});
document.title = window.MAOMAO.productName;
