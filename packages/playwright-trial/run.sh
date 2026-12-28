#!/bin/bash
arm=$1; case=$2; cd "$(dirname "$0")/../.."
unset NODE_TEST_CONTEXT
wrap=(); [ "$case" = app ] && [ "$(uname)" = Linux ] && wrap=(xvfb-run -n "${TRIAL_DISPLAY:-90}" -a)
case $arm in
  T|T2) TRIAL_LIB=today "${wrap[@]}" node --import tsx --test --test-force-exit --single-threaded --test-timeout=${TRIAL_LIMIT:-60000} ${TRIAL_JUNIT:+--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=$TRIAL_JUNIT} packages/playwright-trial/node/$case.trial.ts;;
  L) TRIAL_LIB=next "${wrap[@]}" node --import tsx --test --test-force-exit --single-threaded --test-timeout=${TRIAL_LIMIT:-60000} packages/playwright-trial/node/$case.trial.ts;;
  R) "${wrap[@]}" node packages/playwright-trial/node_modules/@playwright/test/cli.js test -c packages/playwright-trial $case.pw.ts;;
esac
