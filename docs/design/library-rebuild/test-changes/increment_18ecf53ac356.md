# Test changes: bounded search embedding (increment_18ecf53ac356)

Changes beyond the frozen oracle, for the blind reviewer.

1. `knowledge/search/ranked-search.test.ts`: one new test, of 14.20 ("A ranked search embeds the texts its
   vector cache lacks in bounded batches, so its memory does not grow with how many texts miss and a search over
   a library of the live size completes", contract_8525d7d0dc9a), run on both backends through the file's
   `contract` wrapper. It is not in the frozen oracle: the contract was found by the rebuild pilot's first trials
   (increment_7cf2aff82558), where the rebuild's search passed every cache-missing text to the model in one call
   and a search over the 20,443-record trial library went past 6 GB. The test reopens the library, as 14.12
   does, with a stub embedder that wraps the file's fake embedder and records each call's batch size, defines
   300 definitions (each with its own two-letter word) that no vector cache holds, and ranks them by one of
   their words. It asserts that no embed call held more than 64 texts, that all 300 come back ranked by meaning
   with a score above zero, and that the definition the question names, the last defined and so in the last
   batch, ranks first. 64 is the test's bound, not a size the contract fixes: any batch size up to 64 passes.
   Red on the rebuild as it stands: `embed calls held [300,1] texts`.
2. No other test was added, changed or left out.
