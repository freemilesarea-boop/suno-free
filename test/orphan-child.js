const e = require('../lib/engine');
e.configure({ log: (...a) => console.log(...a) });
(async () => {
  const [mode, prof] = process.argv.slice(2);
  const ctx = await e.launchBrowser(prof);
  const pg = ctx.pages()[0] || (await ctx.newPage());
  await pg.goto('data:text/html,<title>ok</title>hi');
  console.log(mode, 'connected, title=', await pg.title());
  if (mode !== 'leave') await ctx.close();
  process.exit(0);
})().catch((err) => {
  console.log('ERR', err.message);
  process.exit(1);
});
