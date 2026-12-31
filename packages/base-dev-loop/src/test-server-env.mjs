export function testServerEnv(server) {
  return { STORYTREE_TEST_PG_URL: patient(server.url), STORYTREE_TEST_PG_ADMIN_URL: patient(server.superuserUrl), STORYTREE_TEST_PG_DATA: server.dataDir };
}

function patient(url) {
  const named = new URL(url);
  named.searchParams.set("connect_timeout", "30");
  return named.href;
}
