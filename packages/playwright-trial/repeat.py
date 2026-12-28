import json, os, random, subprocess, sys, time
try:
    import resource
    used=lambda: sum(resource.getrusage(resource.RUSAGE_CHILDREN)[:2])
except ImportError:
    used=lambda: 0.0
BASH=os.environ.get('TRIAL_BASH','bash')
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),"../..")); out,seed,rounds,arms,cases=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]),sys.argv[4].split(","),sys.argv[5].split(",")
random.seed(seed); os.makedirs(out,exist_ok=True); want={"T":"1.60.0","T2":"1.60.0","L":"1.66.1","R":"1.66.1"}
rows=open(os.path.join(out,f"rows-{seed}.jsonl"),"a")
def one(arm,case,r):
    log=os.path.join(out,f"{case}-{arm}-{seed}-{r}.log"); env={**os.environ,"TRIAL_DISPLAY":str(200+seed*10),"TRIAL_OUT":os.path.join(out,f"res-{seed}")}
    env.pop("TRIAL_JUNIT",None); a=used(); s=time.monotonic()
    with open(log,"w") as f: code=subprocess.run([BASH,"packages/playwright-trial/run.sh",arm,case],cwd=ROOT,stdout=f,stderr=f,env=env).returncode
    wall=time.monotonic()-s; b=used(); said=open(log,encoding="utf8",errors="replace").read()
    return {"round":f"{seed}-{r}","arm":arm,"case":case,"ok":code==0,"wall":round(wall,3),"cpu":round(b-a,3),"version":want[arm] in said,"load":round((os.getloadavg()[0] if hasattr(os,"getloadavg") else 0),1)}
for case in cases:
    for arm in arms: one(arm,case,"warm")
for r in range(rounds):
    jobs=[(a,c) for a in arms for c in cases]; random.shuffle(jobs)
    for a,c in jobs: rows.write(json.dumps(one(a,c,r))+"\n"); rows.flush()
