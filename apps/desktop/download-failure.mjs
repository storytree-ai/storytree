export function namedDownloadFailure(error) {
  const url = error?.options?.url;
  if (url === undefined) return error;
  const reason = error.name === "HTTPError" ? `HTTP ${error.response.statusCode}` : error.code;
  return new Error(`Could not download ${url.origin}${url.pathname}: ${reason}`, { cause: error });
}
