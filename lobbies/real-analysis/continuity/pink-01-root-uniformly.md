---
desq: 1
lobby: real-analysis
topic: continuity
level: pink
gradingMode: drill
subject: Mathematics (long)
source: P2 Real analysis · Continuity and uniform continuity
maxPoints: 12
---

# √x is uniformly continuous

## Task (EN)

Prove that $f(x)=\sqrt x$ is uniformly continuous on $[0,\infty)$, although $f'(x)\to\infty$ as $x\to0^+$.

Hint: first prove $|\sqrt x-\sqrt y|\le\sqrt{|x-y|}$ for $x,y\ge0$.

## Task (FI)

Todista, että $f(x)=\sqrt x$ on tasaisesti jatkuva välillä $[0,\infty)$, vaikka $f'(x)\to\infty$, kun $x\to0^+$.

Vihje: todista ensin, että $|\sqrt x-\sqrt y|\le\sqrt{|x-y|}$, kun $x,y\ge0$.

## Marking guidelines

Answer: for x ≥ y ≥ 0: (sqrt x - sqrt y)^2 ≤ (sqrt x - sqrt y)(sqrt x + sqrt y) = x - y, so |sqrt x - sqrt y| ≤ sqrt|x-y|; δ = ε^2.
6 p: the inequality, with the case x ≥ y (symmetry) and the step sqrt x - sqrt y ≤ sqrt x + sqrt y named.
4 p: δ = ε^2, the same for all points, and the implication.
2 p: a sentence on why the unbounded derivative does not contradict this (the MVT bound fails but the Hölder bound holds).

## Answer
