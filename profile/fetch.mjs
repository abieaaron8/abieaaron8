import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CONFIG_PATH = resolve(__dirname, 'config.json');
const OUTPUT_PATH = resolve(__dirname, 'data', 'github.json');

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
const USERNAME = process.env.GITHUB_USERNAME || config.profile.username;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const ARGS = new Set(process.argv.slice(2));
const FORCE_SAMPLE = ARGS.has('--sample') || ARGS.has('--force-sample');
const STRICT = ARGS.has('--strict');

const GRAPHQL_ENDPOINT = 'https://api.github.com/graphql';

const USER_QUERY = `
query($login: String!, $cursor: String) {
  user(login: $login) {
    login
    name
    followers {
      totalCount
    }
    issues {
      totalCount
    }
    pullRequests {
      totalCount
    }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      totalIssueContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date
            contributionCount
            contributionLevel
            weekday
          }
        }
      }
    }
    repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false, orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        name
        stargazerCount
        forkCount
        primaryLanguage {
          name
        }
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node {
              name
            }
          }
        }
      }
    }
  }
}
`;

const LEVEL_MAP = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4
};

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function computeStreaks(days) {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  let longest = 0;
  let longestStart = null;
  let longestEnd = null;
  let run = 0;
  let runStart = null;

  for (const d of sorted) {
    if (d.count > 0) {
      if (run === 0) runStart = d.date;
      run += 1;
      if (run > longest) {
        longest = run;
        longestStart = runStart;
        longestEnd = d.date;
      }
    } else {
      run = 0;
      runStart = null;
    }
  }

  let current = 0;
  let idx = sorted.length - 1;
  // Allow today to have 0 commits if yesterday had a contribution
  if (idx >= 0 && sorted[idx].count === 0) idx -= 1;
  while (idx >= 0 && sorted[idx].count > 0) {
    current += 1;
    idx -= 1;
  }

  const totalContributions = sorted.reduce((sum, d) => sum + d.count, 0);
  return {
    current,
    longest,
    longestStart,
    longestEnd,
    totalContributions
  };
}

function roundPercentagesTo100(entries) {
  const total = entries.reduce((sum, e) => sum + e.bytes, 0);
  if (total <= 0) return [];
  const exact = entries.map((e) => ({
    name: e.name,
    bytes: e.bytes,
    raw: (e.bytes / total) * 100
  }));
  const floored = exact.map((e) => ({
    name: e.name,
    bytes: e.bytes,
    percent: Math.floor(e.raw),
    remainder: e.raw - Math.floor(e.raw)
  }));
  let diff = 100 - floored.reduce((sum, e) => sum + e.percent, 0);
  const byRemainder = [...floored].sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < byRemainder.length && diff > 0; i += 1) {
    byRemainder[i].percent += 1;
    diff -= 1;
  }
  return floored
    .filter((e) => e.percent > 0)
    .sort((a, b) => b.percent - a.percent || b.bytes - a.bytes)
    .map(({ name, bytes, percent }) => ({ name, bytes, percent }));
}

function aggregateLanguages(repos) {
  const totals = new Map();
  for (const repo of repos) {
    for (const edge of repo.languages?.edges ?? []) {
      const lang = edge.node?.name;
      if (!lang) continue;
      totals.set(lang, (totals.get(lang) ?? 0) + (edge.size ?? 0));
    }
  }
  const sorted = [...totals.entries()]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes);

  const top = sorted.slice(0, 4);
  const restBytes = sorted.slice(4).reduce((sum, e) => sum + e.bytes, 0);
  const combined = restBytes > 0 ? [...top, { name: 'Other', bytes: restBytes }] : top;
  return roundPercentagesTo100(combined);
}

async function graphql(query, variables) {
  const res = await fetch(GRAPHQL_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'abieaaron8-profile-cards'
    },
    body: JSON.stringify({ query, variables })
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL error: ${json.errors.map((e) => e.message).join('; ')}`);
  }
  return json.data;
}

async function fetchFromGitHub(login) {
  let cursor = null;
  let user = null;
  const allRepos = [];
  let pageCount = 0;

  do {
    const data = await graphql(USER_QUERY, { login, cursor });
    if (!data?.user) throw new Error(`GitHub user "${login}" not found`);
    user = data.user;
    const conn = user.repositories;
    allRepos.push(...(conn.nodes ?? []));
    cursor = conn.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
    pageCount += 1;
  } while (cursor && pageCount < 5);

  const stars = allRepos.reduce((sum, r) => sum + (r.stargazerCount ?? 0), 0);
  const cc = user.contributionsCollection;
  const commits = (cc.totalCommitContributions ?? 0) + (cc.restrictedContributionsCount ?? 0);

  const weeks = (cc.contributionCalendar?.weeks ?? []).map((w) => ({
    days: (w.contributionDays ?? []).map((d) => ({
      date: d.date,
      count: d.contributionCount ?? 0,
      level: LEVEL_MAP[d.contributionLevel] ?? 0,
      weekday: d.weekday ?? 0
    }))
  }));
  const flatDays = weeks.flatMap((w) => w.days);
  const streaks = computeStreaks(flatDays);
  const languages = aggregateLanguages(allRepos);

  return {
    schemaVersion: 1,
    username: user.login,
    isSample: false,
    source: 'github-graphql',
    fetchedAt: new Date().toISOString(),
    stats: {
      repositories: user.repositories.totalCount ?? allRepos.length,
      stars,
      commits,
      issues: user.issues?.totalCount ?? cc.totalIssueContributions ?? 0,
      pullRequests: user.pullRequests?.totalCount ?? cc.totalPullRequestContributions ?? 0,
      followers: user.followers?.totalCount ?? 0
    },
    languages,
    streak: {
      current: streaks.current,
      longest: streaks.longest,
      longestStart: streaks.longestStart,
      longestEnd: streaks.longestEnd,
      totalContributions: cc.contributionCalendar?.totalContributions ?? streaks.totalContributions
    },
    calendar: {
      weeks
    }
  };
}

function buildSampleData(reason) {
  const rand = seededRandom(20260408);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  // Build 53 full Sun..Sat weeks ending on today's week
  const endDay = new Date(today);
  const startDay = new Date(today);
  startDay.setUTCDate(endDay.getUTCDate() - (52 * 7 + endDay.getUTCDay()));

  const allDays = [];
  const totalDays = Math.round((endDay - startDay) / 86400000) + 1;

  // Place a crisp, unmistakable 24-day longest streak inside the last third of the year
  const streakEndIdx = totalDays - 52;
  const streakStartIdx = streakEndIdx - 23;
  // And a 6-day current streak ending today
  const currentStartIdx = totalDays - 6;

  for (let i = 0; i < totalDays; i += 1) {
    const dt = new Date(startDay);
    dt.setUTCDate(startDay.getUTCDate() + i);
    const iso = dt.toISOString().slice(0, 10);
    const weekday = dt.getUTCDay();

    let count = 0;
    if (i >= streakStartIdx && i <= streakEndIdx) {
      count = 2 + Math.floor(rand() * 10);
    } else if (i >= currentStartIdx) {
      count = 2 + Math.floor(rand() * 6);
    } else {
      const r = rand();
      // Slightly calmer on weekends, realistic active dev cadence
      const activeProb = weekday === 0 || weekday === 6 ? 0.34 : 0.56;
      if (r < activeProb) {
        const intensity = rand();
        if (intensity < 0.45) count = 1 + Math.floor(rand() * 2);
        else if (intensity < 0.78) count = 3 + Math.floor(rand() * 4);
        else if (intensity < 0.94) count = 7 + Math.floor(rand() * 5);
        else count = 12 + Math.floor(rand() * 6);
      }
      // Keep deliberate gaps immediately around the featured streaks so they stay exact
      if (i === streakStartIdx - 1 || i === streakEndIdx + 1 || i === currentStartIdx - 1) {
        count = 0;
      }
    }

    let level = 0;
    if (count > 0 && count <= 2) level = 1;
    else if (count <= 5) level = 2;
    else if (count <= 9) level = 3;
    else if (count > 9) level = 4;

    allDays.push({ date: iso, count, level, weekday });
  }

  const weeks = [];
  for (let i = 0; i < allDays.length; i += 7) {
    weeks.push({ days: allDays.slice(i, i + 7) });
  }

  const streaks = computeStreaks(allDays);

  return {
    schemaVersion: 1,
    username: USERNAME,
    isSample: true,
    source: 'sample',
    reason,
    fetchedAt: new Date().toISOString(),
    stats: {
      repositories: 12,
      stars: 28,
      commits: 412,
      issues: 19,
      pullRequests: 34,
      followers: 16
    },
    languages: [
      { name: 'Python', bytes: 42000, percent: 42 },
      { name: 'TypeScript', bytes: 28000, percent: 28 },
      { name: 'JavaScript', bytes: 15000, percent: 15 },
      { name: 'CSS', bytes: 9000, percent: 9 },
      { name: 'Other', bytes: 6000, percent: 6 }
    ],
    streak: {
      current: streaks.current,
      longest: streaks.longest,
      longestStart: streaks.longestStart,
      longestEnd: streaks.longestEnd,
      totalContributions: streaks.totalContributions
    },
    calendar: {
      weeks
    }
  };
}

function writeJson(data) {
  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function main() {
  if (FORCE_SAMPLE) {
    const sample = buildSampleData('Generated in sample mode (--sample).');
    writeJson(sample);
    console.log(`Wrote sample GitHub data to ${OUTPUT_PATH}`);
    return;
  }

  if (!TOKEN) {
    const reason = 'GITHUB_TOKEN is not set; GraphQL API unavailable.';
    if (STRICT) {
      throw new Error(reason);
    }
    if (existsSync(OUTPUT_PATH)) {
      try {
        const existing = JSON.parse(readFileSync(OUTPUT_PATH, 'utf8'));
        if (existing && existing.isSample === false) {
          console.log(`No token provided; keeping existing live snapshot at ${OUTPUT_PATH}`);
          return;
        }
      } catch {
        // overwrite corrupted file below
      }
    }
    const sample = buildSampleData(reason);
    writeJson(sample);
    console.log(`[sample] ${reason}`);
    console.log(`Wrote sample GitHub data (flagged isSample: true) to ${OUTPUT_PATH}`);
    return;
  }

  try {
    const live = await fetchFromGitHub(USERNAME);
    writeJson(live);
    console.log(
      `Fetched live GitHub GraphQL data for @${live.username}: ` +
        `${live.stats.repositories} repos, ${live.stats.stars} stars, ${live.stats.commits} commits, ` +
        `${live.streak.totalContributions} contributions (longest streak ${live.streak.longest}d).`
    );
  } catch (err) {
    if (STRICT) throw err;
    console.warn(`[warn] ${err.message}`);
    const sample = buildSampleData(`GraphQL fetch failed: ${err.message}`);
    writeJson(sample);
    console.log(`Wrote fallback sample data (flagged isSample: true) to ${OUTPUT_PATH}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
