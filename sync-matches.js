// sync-matches.js
// يعمل تلقائياً عبر GitHub Actions لسحب مباريات اليوم وحساب النقاط في Supabase

const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!API_FOOTBALL_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing required environment variables.');
  process.exit(1);
}

// تاريخ اليوم بتوقيت القاهرة (YYYY-MM-DD)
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
  return Array.isArray(json.response) ? json.response : [];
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
      league_name: lg.name,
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

  const chunkSize = 500;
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
  const count = await upsertMatches(fixtures, today);
  console.log(`Upserted ${count} matches.`);

  await scoreFinishedMatches();
  console.log('Sync complete.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
