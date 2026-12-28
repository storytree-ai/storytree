import json, os, random, resource, statistics as st, subprocess, sys, time
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),"../..")); out=sys.argv[1]; random.seed(7); rows=[]
CMD={"node":["node","--import","tsx","--test","--test-force-exit","--single-threaded","--test-timeout=60000","--test-concurrency=4","packages/playwright-trial/node/batch/*.trial.ts"],
 "R":["node","packages/playwright-trial/node_modules/@playwright/test/cli.js","test","-c","packages/playwright-trial","--workers=4","runner/batch/"]}
def one(arm):
    env={**os.environ,"TRIAL_LIB":"next" if arm=="L" else "today","TRIAL_OUT":out+"/res-batch"}; a=resource.getrusage(resource.RUSAGE_CHILDREN); s=time.monotonic()
    p=subprocess.run(CMD["R" if arm=="R" else "node"],cwd=ROOT,env=env,capture_output=True,text=True); b=resource.getrusage(resource.RUSAGE_CHILDREN)
    ok=p.returncode==0 and ("10 passed" in p.stdout or "pass 10" in p.stdout)
    return {"arm":arm,"ok":ok,"wall":round(time.monotonic()-s,3),"cpu":round(b.ru_utime+b.ru_stime-a.ru_utime-a.ru_stime,2)}
for arm in ("T","T2","L","R"): one(arm)
for r in range(10):
    order=["T","T2","L","R"]; random.shuffle(order)
    for arm in order: rows.append({"round":r,**one(arm)})
open(out+"/batch.json","w").write(json.dumps(rows))
for arm in ("T","T2","L","R"): print(arm, "ok", sum(r["ok"] for r in rows if r["arm"]==arm), "wall", st.median(r["wall"] for r in rows if r["arm"]==arm), "cpu", st.median(r["cpu"] for r in rows if r["arm"]==arm))
