// sync-matches.js (Egyptian Major + African Cups + Saudi Pro League + Top 5 European + UEFA)
const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!API_FOOTBALL_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing required environment variables.');
  process.exit(1);
}

// البطولات الكبرى المسموح بها (رقم البطولة -> الاسم بالعربي)
const ALLOWED_LEAGUES = {
  // مصر
  233: 'الدوري المصري',
  714: 'كأس مصر',
  // السعودية
  307: 'الدوري السعودي',
  // البطولات الأفريقية (للأهلي والزمالك وبيراميدز والمصري)
  12:  'دوري أبطال أفريقيا',
  20:  'الكونفدرالية الأفريقية',
  533: 'كأس السوبر الأفريقي',
  // الدوريات الـ 5 الكبرى
  39:  'الدوري الإنجليزي',
  140: 'الدوري الإسباني',
  135: 'الدوري الإيطالي',
  78:  'الدوري الألماني',
  61:  'الدوري الفرنسي',
  // البطولات الأوروبية الكبرى
  2:   'دوري أبطال أوروبا',
  3:   'الدوري الأوروبي',
};

// الدوريات المستبعدة صراحةً (الدرجة الثانية المصرية)
const EXCLUDED_LEAGUE_IDS = new Set([887]);

function isAllowedFixture(item) {
  const lg = item.league;
  if (!lg) return false;
  if (EXCLUDED_LEAGUE_IDS.has(lg.id)) return false;
  if (ALLOWED_LEAGUES[lg.id]) return true;

  // تضمين البطولات المصرية الكبرى فقط (كأس، سوبر، رابطة) واستبعاد الدرجات الأدنى
  if (String(lg.country || '').toLowerCase() === 'egypt') {
    const nameLower = String(lg.name || '').toLowerCase();
    if (
      nameLower.includes('second') ||
      nameLower.includes('2nd') ||
      nameLower.includes('third') ||
      nameLower.includes('division b') ||
      nameLower.includes('division c')
    ) {
      return false;
    }
    return true;
  }
  return false;
}

function getLeagueDisplayName(lg) {
  if (ALLOWED_LEAGUES[lg.id]) return ALLOWED_LEAGUES[lg.id];
  const nameLower = String(lg.name || '').toLowerCase();
  if (String(lg.country || '').toLowerCase() === 'egypt') {
    if (nameLower.includes('cup') && !nameLower.includes('super') && !nameLower.includes('league')) return 'كأس مصر';
    if (nameLower.includes('super')) return 'كأس السوبر المصري';
    if (nameLower.includes('league cup')) return 'كأس الرابطة المصرية';
    return `${lg.name} (مصر)`;
  }
  return lg.name;
}

function getCairoDate(offsetDays = 0) {
  const now = new Date();
  now.setUTCDate(now.getUTCDate() + offsetDays);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

async function fetchFixturesByDate(dateStr) {
  const url = `https://v3.football.api-sports.io/fixtures?date=${dateStr}&timezone=Africa/Cairo`;
  const res = await fetch(url, {
    headers: { 'x-apisports-key': API_FOOTBALL_KEY },
  });
  if (!res.ok) {
    throw new Error(`API-Football HTTP ${res.status} for ${dateStr}`);
  }
  const json = await res.json();
  const all = Array.isArray(json.response) ? json.response : [];
  const filtered = all.filter(isAllowedFixture);
  console.log(`[${dateStr}] Total fetched: ${all.length} | Allowed kept: ${filtered.length} | errors: ${JSON.stringify(json.errors)}`);
  if (filtered.length) {
    const summary = [...new Set(filtered.map((x) => `${x.league.id}: ${getLeagueDisplayName(x.league)}`))];
    console.log('Kept leagues:', summary.join(' | '));
  }
  return filtered;
}

async function sbRequest(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: options.prefer || 'return=minimal',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Supabase HTTP ${res.status} on ${path}: ${body}`);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

async function upsertMatches(fixtures, fallbackDate) {
  if (!fixtures.length) return 0;

  const rows = fixtures.map((item) => {
    const fx = item.fixture;
    const lg = item.league;
    const tm = item.teams;
    const gl = item.goals;
    const kickoffIso = fx.date;
    const cairoDate = kickoffIso
      ? new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Africa/Cairo',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(kickoffIso))
      : fallbackDate;

    return {
      id: fx.id,
      league_id: lg.id,
      league_name: getLeagueDisplayName(lg),
      league_logo: lg.logo || null,
      home_team: tm.home.name,
      away_team: tm.away.name,
      home_logo: tm.home.logo || null,
      away_logo: tm.away.logo || null,
      kickoff: kickoffIso,
      match_date: cairoDate,
      status: fx.status?.short || 'NS',
      home_goals: gl.home ?? null,
      away_goals: gl.away ?? null,
      updated_at: new Date().toISOString(),
    };
  });

  const chunkSize = 200;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    await sbRequest('matches?on_conflict=id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: JSON.stringify(chunk),
    });
  }
  return rows.length;
}

async function scoreFinishedMatches() {
  const finished = await sbRequest(
    'matches?select=id&status=eq.FT&scored=eq.false',
    { method: 'GET', prefer: 'return=representation' }
  );
  if (!Array.isArray(finished) || !finished.length) {
    console.log('No newly finished matches to score.');
    return;
  }
  for (const m of finished) {
    const count = await sbRequest('rpc/score_finished_match', {
      method: 'POST',
      prefer: 'return=representation',
      body: JSON.stringify({ p_match_id: m.id }),
    });
    console.log(`Scored match ${m.id}: ${count} prediction(s) processed.`);
  }
}

async function main() {
  const today = getCairoDate(0);
  console.log(`Syncing fixtures for ${today} (Africa/Cairo)...`);

  const fixtures = await fetchFixturesByDate(today);
  const totalUpserted = await upsertMatches(fixtures, today);

  console.log(`Upserted ${totalUpserted} matches total.`);
  await scoreFinishedMatches();
  console.log('Sync complete.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
