chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
chrome.action.onClicked.addListener(tab => {
  if (tab.url?.startsWith('https://www.douyin.com/') || !tab.url) {
    chrome.tabs.sendMessage(tab.id,{type:'show'}).catch(()=>chrome.runtime.openOptionsPage());
  } else chrome.runtime.openOptionsPage();
});
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if (!sender.url?.startsWith('https://www.douyin.com/')) return;
  if (msg.type==='settings') {chrome.runtime.openOptionsPage(); return;}
  if (msg.type!=='generate') return;
  generate(msg).then(reply=>respond({reply}),e=>respond({error:e.message}));
  return true;
});
async function callModel(base, model, key, messages) {
  const headers={'Content-Type':'application/json'};
  if(key) headers.Authorization='Bearer '+key;
  const response=await fetch(base.replace(/\/+$/,'')+'/chat/completions',{method:'POST',headers,body:JSON.stringify({model,messages,stream:false}),redirect:'error',signal:AbortSignal.timeout(90000)});
  if(!response.ok) throw Error('模型服务返回 HTTP '+response.status+'，请检查密钥、模型及媒体格式。');
  const reply=(await response.json()).choices?.[0]?.message?.content;
  if(typeof reply!=='string'||!reply.trim()) throw Error('模型没有返回回复文本。');
  return reply.trim();
}
function decodeHtml(text) {
  return text.replace(/<[^>]+>/g,' ').replace(/&(?:nbsp|ensp|emsp);/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&quot;/gi,'"').replace(/&#39;/gi,"'").replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCodePoint(parseInt(h,16))).replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/\s+/g,' ').trim();
}
function parseBingResults(html) {
  const items=[];
  for(const match of html.matchAll(/<li[^>]*class="[^"]*\bb_(?:ans|algo)\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)){
    const block=match[1];
    const title=decodeHtml(block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1]||'');
    const snippet=decodeHtml(block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]||block.match(/<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]||'');
    if(title||snippet) items.push(`${items.length+1}. ${title}${snippet?'：'+snippet:''}`);
    if(items.length>=5) break;
  }
  return items.join('\n');
}
function weatherDesc(code) {
  const map={0:'晴',1:'晴间多云',2:'多云',3:'阴',45:'雾',48:'冻雾',51:'小毛毛雨',53:'毛毛雨',55:'密毛毛雨',61:'小雨',63:'中雨',65:'大雨',71:'小雪',73:'中雪',75:'大雪',77:'米雪',80:'小阵雨',81:'中阵雨',82:'强阵雨',85:'小阵雪',86:'大阵雪',95:'雷阵雨',96:'雷阵雨伴冰雹',99:'强雷阵雨伴冰雹'};
  return map[code]||'未知天气';
}
async function fetchWeather(query) {
  const city=query.replace(/今天|今日|明天|后天|最近|这几天|实时|现在|的|天气|预报|气温|温度|怎么样|如何|查询/g,'').trim()||'北京';
  const geoRes=await fetch('https://geocoding-api.open-meteo.com/v1/search?name='+encodeURIComponent(city)+'&count=1&language=zh',{signal:AbortSignal.timeout(8000)});
  if(!geoRes.ok) throw Error('地理编码返回 HTTP '+geoRes.status);
  const place=(await geoRes.json()).results?.[0];
  if(!place) return null;
  const wxUrl=`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=3`;
  const wxRes=await fetch(wxUrl,{signal:AbortSignal.timeout(8000)});
  if(!wxRes.ok) throw Error('天气接口返回 HTTP '+wxRes.status);
  const wx=await wxRes.json();
  const cur=wx.current, daily=wx.daily;
  const lines=[`地点：${place.name}${place.admin1&&place.admin1!==place.name?'（'+place.admin1+'）':''}`];
  if(cur) lines.push(`当前实况：${weatherDesc(cur.weather_code)}，气温 ${cur.temperature_2m}°C，相对湿度 ${cur.relative_humidity_2m}%，风速 ${cur.wind_speed_10m} km/h`);
  if(daily?.time?.length){
    lines.push('近期预报：');
    daily.time.forEach((d,i)=>lines.push(`- ${d}：${weatherDesc(daily.weather_code[i])}，${daily.temperature_2m_min[i]}°C ~ ${daily.temperature_2m_max[i]}°C`));
  }
  return lines.join('\n');
}
function extractSearchQuery(reply) {
  const match=reply.match(/^\s*(?:```(?:json)?\s*)?(\{[\s\S]*?"search"\s*:[\s\S]*?\})\s*(?:```)?\s*$/i);
  if(!match) return null;
  try {
    const query=JSON.parse(match[1])?.search;
    return typeof query==='string'&&query.trim()?query.trim():null;
  } catch {return null;}
}
async function fetchExchangeRate(query) {
  const table=[[/美元|美金|\bUSD\b/i,'USD','美元'],[/人民币|RMB|\bCNY\b/i,'CNY','人民币'],[/欧元|\bEUR\b/i,'EUR','欧元'],[/英镑|\bGBP\b/i,'GBP','英镑'],[/日元|日币|\bJPY\b/i,'JPY','日元'],[/港币|港元|\bHKD\b/i,'HKD','港币'],[/韩元|韩币|\bKRW\b/i,'KRW','韩元'],[/澳元|\bAUD\b/i,'AUD','澳元'],[/加元|\bCAD\b/i,'CAD','加元'],[/新加坡元|新币|\bSGD\b/i,'SGD','新加坡元'],[/泰铢|\bTHB\b/i,'THB','泰铢'],[/新台币|台币|\bTWD\b/i,'TWD','新台币']];
  const found=table.filter(([re])=>re.test(query)).map(([,code,label])=>({code,label}));
  const from=found[0]||{code:'USD',label:'美元'};
  const to=found[1]||(from.code==='CNY'?{code:'USD',label:'美元'}:{code:'CNY',label:'人民币'});
  const res=await fetch('https://open.er-api.com/v6/latest/'+from.code,{signal:AbortSignal.timeout(8000)});
  if(!res.ok) throw Error('汇率接口返回 HTTP '+res.status);
  const data=await res.json();
  if(data.result!=='success'||!data.rates?.[to.code]) return null;
  return `汇率参考（更新时间：${data.time_last_update_utc}）：\n1 ${from.label}（${from.code}）≈ ${data.rates[to.code].toFixed(4)} ${to.label}（${to.code}）`;
}
async function webSearch(query, {searchUrl, searchKey}) {
  if(searchUrl){
    const headers={'Content-Type':'application/json'};
    if(searchKey) headers.Authorization='Bearer '+searchKey;
    const response=await fetch(searchUrl,{method:'POST',headers,body:JSON.stringify({query,max_results:5,search_depth:'basic'}),redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!response.ok) throw Error('搜索接口返回 HTTP '+response.status);
    const data=await response.json();
    const list=data.results||data.data?.webPages?.value||data.webPages?.value||[];
    if(Array.isArray(list)&&list.length){
      return list.slice(0,5).map((r,i)=>`${i+1}. ${r.title||r.name||''}：${r.content||r.snippet||r.summary||''}`.trim()).join('\n').slice(0,3000);
    }
    return typeof data.answer==='string'&&data.answer?data.answer.slice(0,3000):JSON.stringify(data).slice(0,2000);
  }
  if(/天气|气温|温度|下雨|下雪/.test(query)){
    const weather=await fetchWeather(query).catch(()=>null);
    if(weather) return weather;
  }
  if(/汇率|换算|兑|美金|美元|欧元|英镑|日元|港币/.test(query)&&/汇率|兑|换/.test(query)){
    const fx=await fetchExchangeRate(query).catch(()=>null);
    if(fx) return fx;
  }
  const response=await fetch('https://cn.bing.com/search?q='+encodeURIComponent(query)+'&ensearch=0',{headers:{'Accept-Language':'zh-CN,zh;q=0.9'},signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw Error('Bing 搜索返回 HTTP '+response.status);
  const parsed=parseBingResults(await response.text());
  return parsed||'未检索到有效网页摘要。';
}
async function generate({history,parts}) {
  const config=await chrome.storage.local.get(['base','model','key','tone','persona','searchEnabled','searchUrl','searchKey']);
  const {base,model,key,tone,persona,searchEnabled}=config;
  if (!base || !model) throw Error('请先打开模型设置，填写服务地址和模型名称。');
  const roleSetting=(persona||'').trim();
  const systemBase='你在帮助用户回复抖音私信。根据对话和实际可见媒体，用中文自然地回复对方。只输出一条可直接发送的消息。口吻：'+(tone||'简短随和')+(roleSetting?'\n身份与人设设定：'+roleSetting:'');
  if(!searchEnabled){
    return callModel(base,model,key,[{role:'system',content:systemBase},...history,{role:'user',content:parts}]);
  }
  const decisionPrompt=systemBase+'\n如果对方最新消息需要查询实时信息（如天气、新闻、汇率、日期、价格、赛事、近期事件等）或你不确定的冷门事实/型号参数/具体步骤才能准确回答，请不要编造，只输出一行 JSON：{"search":"精简搜索词"}。如果不需要联网查询，请直接输出最终回复正文。';
  const firstReply=await callModel(base,model,key,[{role:'system',content:decisionPrompt},...history,{role:'user',content:parts}]);
  const query=extractSearchQuery(firstReply);
  if(!query) return firstReply;
  let searchContext='';
  try {
    searchContext=await webSearch(query,config);
  } catch (e) {
    searchContext='联网搜索失败（'+e.message+'），请如实说明暂时无法查询实时信息，不要编造。';
  }
  const now=new Date().toLocaleString('zh-CN',{hour12:false});
  const groundedPrompt=`${systemBase}\n当前时间：${now}。\n以下是联网搜索「${query}」的实时参考结果：\n${searchContext}\n请结合以上信息自然地回复对方，不要提及搜索过程。`;
  return callModel(base,model,key,[{role:'system',content:groundedPrompt},...history,{role:'user',content:parts}]);
}
