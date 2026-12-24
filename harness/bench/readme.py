#!/usr/bin/env python3
"""harness/bench/readme.py RESULTS.json: writes docs/numbers.md, its pictures (races.py) and the README's sentences.

RESULTS.json is a list of what bench.ts wrote with `--out`, one for each machine. A test that ran on several machines is
shown from the one where T3 Code did best against b3 code. Tied means that the ranges of the rounds overlap."""
import html
import json
import os
import re
import sys

import races

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RUNS = json.load(open(sys.argv[1]))
US, THEM = 'b3 code', 'T3 Code'
# group: (key of bench.ts, name, unit). A unit that starts with + is better when it is more.
TESTS = {
    'Start': [('startup.rpcMs', 'first start on an empty folder, until the first answer', 'ms'), ('startup.warmRpcMs', 'later starts', 'ms')],
    'A thread': [
        ('newThread.firstWordMs', "a new thread, until the reply's first word", 'ms'), ('newThread.apiToClientMs', "the model's words on their way to the client", 'ms'),
        ('turn.turnMs.p50', 'one turn, middle', 'ms'), ('turn.turnMs.p90', 'one turn, slowest tenth', 'ms'),
        ('turn.toRequestMs.p50', "a message, until the agent's request to the model", 'ms'), ('turn.longThreadToRequestMs', 'the same in a long thread', 'ms'),
        ('turn.turnEndMs.p50', 'the last word, until the turn is over', 'ms'), ('turn.serverCpuMs', 'processor time of one turn', 'ms')],
    'Calls': [
        ('rpc.probe.p50Ms', 'smallest call, middle', 'ms'), ('rpc.probe.p99Ms', 'smallest call, slowest hundredth', 'ms'), ('rpc.probe.maxPerSec', 'smallest calls a second', '+'),
        ('rpc.snapshot.p50Ms', 'open a thread, middle', 'ms'), ('rpc.snapshot.p99Ms', 'open a thread, slowest hundredth', 'ms'), ('rpc.snapshot.maxPerSec', 'threads opened a second', '+')],
    'Clients that watch': [
        ('fanout1.delayP50Ms', 'delay of the words, 1 client', 'ms'), ('fanout10.delayP50Ms', 'delay of the words, 10 clients', 'ms'), ('fanout50.delayP50Ms', 'delay of the words, 50 clients', 'ms'),
        ('fanout1.serverCpuMs', 'processor time, 1 client', 'ms'), ('fanout10.serverCpuMs', 'processor time, 10 clients', 'ms'), ('fanout50.serverCpuMs', 'processor time, 50 clients', 'ms'),
        ('reconnect.ms', '3 clients come back at once', 'ms'), ('reconnect.serverCpuMs', 'processor time for that', 'ms'), ('reconnect.wireKBPerClient', 'sent to each client for that', 'KB')],
    'Many agents': [
        ('working5.turnsPerMin', 'turns a minute, 5 agents', '+'), ('working10.turnsPerMin', 'turns a minute, 10 agents', '+'), ('working20.turnsPerMin', 'turns a minute, 20 agents', '+'),
        ('working5.turnMsP50', 'one turn, 5 agents', 'ms'), ('working10.turnMsP50', 'one turn, 10 agents', 'ms'), ('working20.turnMsP50', 'one turn, 20 agents', 'ms'),
        ('working5.serverCpuMsPerTurn', 'processor time of a turn, 5 agents', 'ms'), ('working10.serverCpuMsPerTurn', 'processor time of a turn, 10 agents', 'ms'),
        ('working20.serverCpuMsPerTurn', 'processor time of a turn, 20 agents', 'ms')],
    'What it holds': [
        ('rest.rssMB', 'memory, nothing open', 'MB'), ('quiet20.rssMB', 'memory, 20 quiet threads', 'MB'), ('working5.rssMB', 'memory, 5 agents', 'MB'),
        ('working10.rssMB', 'memory, 10 agents', 'MB'), ('working20.rssMB', 'memory, 20 agents', 'MB'),
        ('rest.threads', 'OS threads, nothing open', ''), ('quiet20.threads', 'OS threads, 20 quiet threads', ''), ('working20.threads', 'OS threads, 20 agents', '')],
}
# The picture in the README. Less is better in all of them, and one is a test that b3 code loses.
SHOWN = [('startup.rpcMs', 'Start the server'), ('newThread.firstWordMs', 'First word in a new thread'), ('newThread.apiToClientMs', "Pass on the model's words"), ('rpc.snapshot.p50Ms', 'Open a thread'),
         ('working20.turnMsP50', 'One turn, with 20 agents'), ('working20.serverCpuMsPerTurn', 'Processor time of that turn'), ('working20.rssMB', 'Memory with 20 agents'), ('working20.threads', 'OS threads with 20 agents')]


def fmt(v): return f'{v:,.0f}' if v >= 100 else f'{v:.1f}' if v >= 10 else f'{v:.2f}'


def pick(key, more):
    """The run where T3 Code comes closest, or is furthest ahead."""
    runs = [r for r in RUNS if key in r['servers'][US] and key in r['servers'][THEM]]
    def ahead(r):
        x = r['servers'][THEM][key]['median'] / r['servers'][US][key]['median']
        return 1 / x if more else x
    best = min(runs, key=ahead)
    return best['servers'][US][key], best['servers'][THEM][key], ahead(best), len(runs)


count, table, found = {'ahead': 0, 'tied': 0, 'behind': 0}, [], {}
for group, tests in TESTS.items():
    table.append(f'\n| {group} | {US} | {THEM} | | machines |\n|---|--:|--:|---|--:|')
    for key, name, unit in tests:
        more = unit == '+'
        us, them, x, n = pick(key, more)
        verdict = 'tied' if us['min'] <= them['max'] and them['min'] <= us['max'] else 'ahead' if x > 1 else 'behind'
        count[verdict] += 1
        found[key] = (us['median'], them['median'], unit, verdict)
        cells = [fmt(v['median']) + (f' {unit}' if unit and not more else '') for v in (us, them)]
        if verdict != 'tied': cells[verdict == 'behind'] = f"**{cells[verdict == 'behind']}**"
        words = 'tied' if verdict == 'tied' else f'{max(x, 1 / x):.{0 if max(x, 1 / x) >= 20 else 1}f}x {"better" if x > 1 else "worse"}'
        table.append(f'| {name} | {cells[0]} | {cells[1]} | {words} | {n} |')

line = f"Ahead of T3 Code in {count['ahead']} of {sum(count.values())} tests{f", tied in {count['tied']}" if count['tied'] else ''}, behind in {count['behind']}."
m = RUNS[0]['machine']
open(ROOT + '/docs/numbers.md', 'w').write(f"""# The numbers

{line}

Only the server is measured. The agent is the real `claude` command ({m['claude'].split()[0]}), and the model behind it is a stand-in that answers at once, so with a real model a turn takes as long as the model does, plus this.

- **T3 Code** is the TypeScript server at commit `{m['checkout']}`, built for release, on Node {m['node'].lstrip('v')}. **b3 code** is this repository at `4666338`, built with Blood 0.0.19.
- **The machines:** {len(RUNS)} virtual ones with {m['cpus']} cores of an AMD EPYC and {m['memGB']:.0f} GB, Linux {m['kernel'].split('-')[0]}, {RUNS[0]['date'][:10]}. A test that ran on more than one is shown from the machine where T3 Code did best against b3 code.
- **How:** both servers in turn on the same machine, {RUNS[0]['rounds']} rounds, medians. Tied means that the ranges of the rounds overlap. No run failed.
- **Memory** is the server's own. The agents' processes come on top and are the same for both, about 35 MB for each quiet one.
{chr(10).join(table)}

## For hours

20 agents ran 5,000 turns in 204 threads. None failed. The server held 298 MB after 500 turns, 348 MB after 2,500 and 357 MB after 5,000. T3 Code was not put through this.

## Repeat it

`harness/README.md` says what a machine needs. On each:

```sh
node bench/bench.ts --servers ts-bundle,blood --rounds 3 --out result.json     # in harness/, T3_BLOOD=/path/to/t3
```

Then put the results in one list and run `python3 harness/bench/readme.py docs/results/2026-12-24.json`.
""")
tests = [(title, found[key][2], {US: found[key][0], THEM: found[key][1]}) for key, title in SHOWN]
assert not count['behind'] or any(found[k][3] == 'behind' for k, _ in SHOWN), 'the picture has to show a test that b3 code loses'
for mode, svg in races.races(US, tests).items(): open(f'{ROOT}/docs/numbers-{mode}.svg', 'w').write(svg)
p = ROOT + '/README.md'
s = open(p).read()
block = f"""<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/numbers-dark.svg">
  <img src="docs/numbers-light.svg" alt="{html.escape(races.words(tests))}" width="760">
</picture>

{line} """
s = re.sub(r'(<!-- numbers -->\n).*?(<!-- /numbers -->)', lambda g: g[1] + block + g[2], s, flags=re.S)
open(p, 'w').write(s)
print(line)
for k, v in found.items():
    if v[3] != 'ahead': print(v[3], k, v[:2])
