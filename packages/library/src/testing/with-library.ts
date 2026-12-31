export async function withLibrary<L extends { cleanup(): Promise<void> }>(backend: { open(): Promise<L> }, body: (library: L) => Promise<void>): Promise<void> {
  const library = await backend.open();
  try {
    await body(library);
  } finally {
    await library.cleanup();
  }
}
