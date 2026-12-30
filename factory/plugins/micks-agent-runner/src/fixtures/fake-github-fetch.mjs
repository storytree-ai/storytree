export const PRELOADED_TOKEN = ["ghs", "pR3lOaD7eD2kV6yQ9bM3cT7xL1jR5gF0aZ4e"].join("_");
export const FAKE_GITHUB = "STAND_IN_GITHUB";

const fake = async (url, init = {}) => {
  if (init.method === "POST" && /^https:\/\/api\.github\.com\/app\/installations\/\d+\/access_tokens$/.test(String(url))) {
    return new Response(JSON.stringify({ token: PRELOADED_TOKEN, expires_at: new Date(Date.now() + 60 * 60_000).toISOString() }), { status: 201 });
  }
  return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
};

if (process.env[FAKE_GITHUB]) globalThis.fetch = fake;
