// Fake Jobber for the scheduler tests: OAuth + Visits query. Synthetic data only. Counts mutations (must stay 0).
const http = require('http');
const st = { access: 'acc-1', refresh: 'ref-1', n: 1, gql: 0, mutations: 0, ops: [], visits: [], fail: false };
const users = { U1: 'Mike Jobber', U2: 'Helper Jobber', U3: 'Tom Jobber', U9: 'Nobody Linked' };
http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => body += c); req.on('end', () => {
    const u = new URL(req.url, 'http://x'), j = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/set') { const b = JSON.parse(body); if (b.visits) st.visits = b.visits.map((v) => Object.assign({}, v, { assignedUsers: { nodes: (v.users || []).map((id) => ({ id, name: { full: users[id] || id } })) } })); if ('fail' in b) st.fail = b.fail; if (b.rotate) st.access = 'acc-x' + Date.now(); if (b.resetStats) { st.mutations = 0; st.ops = []; } return j(200, { ok: true }); }
    if (u.pathname === '/stats') return j(200, { gql: st.gql, mutations: st.mutations, ops: st.ops });
    if (u.pathname === '/jb/api/oauth/authorize') { const ru = new URL(u.searchParams.get('redirect_uri')); ru.searchParams.set('code', 'CODE1'); ru.searchParams.set('state', u.searchParams.get('state')); res.writeHead(302, { Location: ru.toString() }); return res.end(); }
    if (u.pathname === '/jb/api/oauth/token') { const f = new URLSearchParams(body);
      if (f.get('client_id') !== 'jb-id' || f.get('client_secret') !== 'jb-secret') return j(401, { error: 'invalid_client' });
      if ((f.get('grant_type') === 'authorization_code' && f.get('code') === 'CODE1') || (f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === st.refresh)) { st.n++; st.access = 'acc-' + st.n; st.refresh = 'ref-' + st.n; return j(200, { access_token: st.access, refresh_token: st.refresh }); }
      return j(400, { error: 'invalid_grant' }); }
    if (u.pathname === '/jb/api/graphql') { st.gql++;
      if (req.headers.authorization !== 'Bearer ' + st.access) return j(401, { message: 'unauthorized' });
      const { query, variables: v } = JSON.parse(body); const m = query.match(/^\s*(query|mutation)\s+(\w+)/) || []; st.ops.push(m[2]); if (m[1] === 'mutation') st.mutations++;
      if (st.fail) return j(500, { errors: [{ message: 'boom' }] });
      if (m[2] === 'Visits') { const a = Date.parse(v.after), b = Date.parse(v.before); const l = st.visits.filter((x) => Date.parse(x.startAt) > a && Date.parse(x.startAt) < b);
        const i = v.cursor ? Number(v.cursor) : 0, page = l.slice(i, i + 3); return j(200, { data: { visits: { nodes: page, pageInfo: { hasNextPage: i + 3 < l.length, endCursor: String(i + 3) } } } }); }
      return j(200, { errors: [{ message: 'unknown op ' + m[2] }] }); }
    j(404, {});
  });
}).listen(8791, '127.0.0.1', () => console.log('sched mock up'));
