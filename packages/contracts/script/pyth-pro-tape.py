import json,urllib.request,sys,struct,concurrent.futures as cf,collections
R='https://mainnet.base.org'
def rpc(m,p):
    q=urllib.request.Request(R,json.dumps({'jsonrpc':'2.0','id':1,'method':m,'params':p}).encode(),{'content-type':'application/json','user-agent':'curl/8.7.1'})
    for _ in range(8):
        try: return json.load(urllib.request.urlopen(q,timeout=30))['result']
        except Exception as e:
            err=e; import time; time.sleep(1.5)
    raise err
W={0:8,1:8,2:8,3:2,4:2,5:8,9:2,10:8,11:8}
def updates(b):
    out=[]; i=0
    while True:
        i=b.find(bytes.fromhex('2a22999a'),i)
        if i<0 or i+71>len(b): break
        L=struct.unpack('>H',b[i+69:i+71])[0]; p=b[i+71:i+71+L]
        if p[:4].hex()!='93c7d375': i+=4; continue
        try:
            ts=struct.unpack('>Q',p[4:12])[0]; ch=p[12]; n=p[13]; j=14; feeds=[]
            for _ in range(n):
                fid=struct.unpack('>I',p[j:j+4])[0]; j+=4; np_=p[j]; j+=1; pr={}
                for _ in range(np_):
                    pid=p[j]; j+=1
                    if pid in W:
                        v=p[j:j+W[pid]]; j+=W[pid]
                        pr[pid]=struct.unpack('>q',v)[0] if W[pid]==8 else struct.unpack('>h',v)[0]
                    else:
                        ex=p[j]; j+=1
                        if ex: j+=8
                feeds.append(dict(id=fid,price=pr.get(0),expo=pr.get(4),session=pr.get(9)))
            out.append(dict(update='0x'+b[i:i+71+L].hex(),ts=ts,ch=ch,feeds=feeds))
        except Exception: pass
        i+=71+L
    return out
def scan(n):
    blk=rpc('eth_getBlockByNumber',[hex(n),True]); res=[]
    for t in blk['transactions']:
        if '2a22999a' in t['input']:
            for u in updates(bytes.fromhex(t['input'][2:])): u.update(tx=t['hash'],block=n,blockTs=int(blk['timestamp'],16)); res.append(u)
    return res
end=int(sys.argv[2]) if len(sys.argv)>2 and sys.argv[2]!='0' else int(rpc('eth_blockNumber',[]),16)
N=int(sys.argv[1]); allu=[]
with cf.ThreadPoolExecutor(3) as ex:
    for r in ex.map(scan, range(end-N,end)): allu+=r
json.dump(allu,open(sys.argv[3] if len(sys.argv)>3 else 'lazer-collect.json','w'))
c=collections.Counter((f['id'],u['ch']) for u in allu for f in u['feeds']); print(len(allu),'updates', end-N, end); print(c.most_common(30))
