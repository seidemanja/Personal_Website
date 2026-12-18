import { bls2027 } from './_blsSchedule.js';

const types = {
  'Employment Situation': ['Jobs report', 'Very high', 'Hiring and wage growth can shift expectations for Fed rates and economic growth.'],
  'Consumer Price Index': ['CPI inflation', 'Very high', 'A surprise in consumer inflation can move rate expectations, bonds and stocks.'],
  'Producer Price Index': ['PPI inflation', 'High', 'Producer prices can signal changes in inflation and company margins.'],
  'Job Openings and Labor Turnover Survey': ['JOLTS', 'High', 'Job openings and quits can signal whether the labor market is cooling.'],
  'Employment Cost Index': ['Employment costs', 'High', 'Wage costs can influence inflation and the Fed’s rate outlook.'],
};
const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const blsUrl = 'https://www.bls.gov/schedule/';
const beaUrl = 'https://www.bea.gov/news/schedule';
const fedUrl = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';

function event(date, time, name, impact, explanation, source, url) {
  return { date, time, name, impact, explanation, source, url };
}
function blsEvent([date, time, type]) {
  const [name, impact, explanation] = types[type];
  return event(date, time, name, impact, explanation, 'BLS', blsUrl);
}
async function page(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error('Schedule unavailable');
  return res.text();
}
function parseBls(html, year) {
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const rows = [...plain.matchAll(/(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(\w+) (\d+),\s+(\d{4})\s+(\d\d:\d\d [AP]M)\s+(Employment Situation|Consumer Price Index|Producer Price Index|Job Openings and Labor Turnover Survey|Employment Cost Index) for/g)];
  return rows.flatMap(([, month, day, y, time, title]) => {
    const type = Object.keys(types).find(t => title.trim() === t);
    const m = months.indexOf(month) + 1;
    if (!type || +y !== year || !m) return [];
    return [blsEvent([y + '-' + String(m).padStart(2,'0') + '-' + day.padStart(2,'0'), time, type])];
  });
}
function parseBea(html) {
  const year = Number(html.match(/Year (\d{4})/)?.[1]);
  if (!year) return [];
  return [...html.matchAll(/<tr class="scheduled-releases-type-press">([\s\S]*?)<\/tr>/g)].flatMap(([, row]) => {
    const date = row.match(/class="release-date">([^<]+)/)?.[1]?.trim().match(/^(\w+) (\d+)$/);
    const time = row.match(/class="text-muted">([^<]+)/)?.[1]?.trim();
    const title = row.match(/class="release-title[^"]*"[^>]*>([^<]+)/)?.[1]?.trim();
    if (!date || !time || !title || !months.includes(date[1])) return [];
    const day = year + '-' + String(months.indexOf(date[1])+1).padStart(2,'0') + '-' + date[2].padStart(2,'0');
    if (title.startsWith('GDP (')) return [event(day,time,'GDP · ' + title.match(/^GDP \(([^)]+)/)[1],'High','GDP revisions can change expectations for growth and corporate earnings.','BEA',beaUrl)];
    if (title.startsWith('Personal Income and Outlays')) return [event(day,time,'PCE inflation and spending','Very high','The Fed’s preferred inflation measure and consumer spending can shift rate expectations.','BEA',beaUrl)];
    return [];
  });
}
function parseFed(html) {
  const sections = [...html.matchAll(/<h4><a[^>]*>(\d{4}) FOMC Meetings<\/a><\/h4>([\s\S]*?)(?=<div class="panel-heading">|$)/g)];
  return sections.flatMap(([, year, body]) => [...body.matchAll(/<div class="[^"]*row fomc-meeting[^"]*"[\s\S]*?fomc-meeting__month[^"]*"><strong>(\w+)<\/strong><\/div>[\s\S]*?fomc-meeting__date[^"]*">([\d\-]+)\*?<\/div>/g)].flatMap(([,month,days]) => {
    const m = months.indexOf(month)+1;
    if (!m || (year === '2027' && month === 'October')) return [];
    const day = days.split('-').at(-1);
    return [event(year+'-'+String(m).padStart(2,'0')+'-'+day.padStart(2,'0'),'2:00 PM','Fed rate decision','Very high','The policy decision and guidance can rapidly reprice interest rates and equities.','Federal Reserve',fedUrl)];
  }));
}
export async function economicCalendar() {
  const now = new Date();
  const year = Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric'}).format(now));
  const requests = [
    page(blsUrl + year + '/home.htm').then(h => parseBls(h,year)),
    page(blsUrl + (year+1) + '/home.htm').then(h => parseBls(h,year+1)),
    page(beaUrl).then(parseBea),
    page(beaUrl+'/next-year').then(parseBea),
    page(fedUrl).then(parseFed),
  ];
  const results = await Promise.allSettled(requests);
  const live = results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
  const fallback = bls2027.map(blsEvent);
  for (const item of fallback) {
    if (!live.some(x => x.source === 'BLS' && x.date.slice(0,7) === item.date.slice(0,7) && x.name === item.name)) live.push(item);
  }
  const beaFallback = [["2026-12-23","Third Estimate"],["2026-12-23","PCE"],["2027-01-28","Advance Estimate"],["2027-01-28","PCE"],["2027-02-25","Second Estimate"],["2027-02-25","PCE"],["2027-03-31","Third Estimate"],["2027-03-31","PCE"],["2027-04-29","Advance Estimate"],["2027-04-29","PCE"],["2027-05-27","Second Estimate"],["2027-05-27","PCE"],["2027-06-25","Third Estimate"],["2027-06-25","PCE"],["2027-07-29","Advance Estimate"],["2027-07-29","PCE"],["2027-08-25","Second Estimate"],["2027-08-25","PCE"],["2027-09-30","Third Estimate"],["2027-09-30","PCE"],["2027-10-28","Advance Estimate"],["2027-10-28","PCE"],["2027-11-24","Second Estimate"],["2027-11-24","PCE"],["2027-12-22","Third Estimate"],["2027-12-22","PCE"]];
  for (const [date, type] of beaFallback) {
    const name = type === 'PCE' ? 'PCE inflation and spending' : 'GDP · ' + type;
    if (live.some(x => x.source === 'BEA' && x.date.slice(0,7) === date.slice(0,7) && x.name === name)) continue;
    live.push(type === 'PCE'
      ? event(date,'8:30 AM',name,'Very high','The Fed’s preferred inflation measure and consumer spending can shift rate expectations.','BEA',beaUrl)
      : event(date,'8:30 AM',name,'High','GDP revisions can change expectations for growth and corporate earnings.','BEA',beaUrl));
  }
  // Use the revised 2027 meeting schedule published November 12, 2026.
  for (let i = live.length - 1; i >= 0; i--) {
    if (live[i].source === 'Federal Reserve' && live[i].date.startsWith('2027')) live.splice(i,1);
  }
  // The published 2027 Fed schedule is available even if the Fed blocks requests.
  if (!live.some(x => x.source === 'Federal Reserve' && x.date.startsWith('2027'))) {
    for (const date of ['2027-01-27','2027-03-17','2027-04-28','2027-06-09','2027-07-28','2027-09-15','2027-11-17']) {
      live.push(event(date,'2:00 PM','Fed rate decision','Very high','The policy decision and guidance can rapidly reprice interest rates and equities.','Federal Reserve',fedUrl));
    }
  }
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const end = new Date(today+'T00:00:00Z'); end.setUTCDate(end.getUTCDate()+30);
  const unique = [...new Map(live.map(x => [x.date + '|' + x.name, x])).values()];
  return unique.filter(x => x.date >= today && x.date <= end.toISOString().slice(0,10))
    .sort((a,b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}
