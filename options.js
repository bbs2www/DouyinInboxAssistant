const fields = ['base','model','key','tone','persona','searchUrl','searchKey'];
const validateUrl = (raw, label) => {
  const url = new URL(raw);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) {
    throw Error(label + '请使用 HTTPS 或本机 HTTP 服务地址。');
  }
  return url.protocol + '//' + url.hostname + '/*';
};
chrome.storage.local.get([...fields, 'searchEnabled']).then(config => {
  for (const name of fields) {
    document.getElementById(name).value = config[name] || '';
  }
  document.getElementById('searchEnabled').checked = Boolean(config.searchEnabled);
});
document.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  const status = document.querySelector('output');
  try {
    const config = Object.fromEntries(fields.map(name => [name, document.getElementById(name).value.trim()]));
    config.searchEnabled = document.getElementById('searchEnabled').checked;
    const origins = [validateUrl(config.base, '模型服务地址')];
    if (config.searchEnabled) {
      if (config.searchUrl) origins.push(validateUrl(config.searchUrl, '自定义搜索接口'));
      else origins.push('https://cn.bing.com/*','https://geocoding-api.open-meteo.com/*','https://api.open-meteo.com/*','https://open.er-api.com/*');
    }
    if (!await chrome.permissions.request({origins})) throw Error('未获得模型或搜索服务访问权限。');
    await chrome.storage.local.set(config);
    status.textContent = '设置已保存。';
  } catch (e) {status.textContent = e.message;}
};
