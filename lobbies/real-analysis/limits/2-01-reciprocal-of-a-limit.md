---
desq: 1
lobby: real-analysis
topic: limits
level: 2
gradingMode: drill
subject: Mathematics (long)
source: P2 Real analysis · ε-δ limits
maxPoints: 12
---

# The reciprocal of a limit

## Task (EN)

Let $\displaystyle\lim_{x\to c}f(x)=L$ with $L\neq0$. Prove from the definition that $\displaystyle\lim_{x\to c}\frac1{f(x)}=\frac1L$.

Your proof must explain why $\dfrac1{f(x)}$ is defined for $x$ near $c$.

## Task (FI)

Olkoon $\displaystyle\lim_{x\to c}f(x)=L$, missä $L\neq0$. Todista määritelmän avulla, että $\displaystyle\lim_{x\to c}\frac1{f(x)}=\frac1L$.

Todistuksesta on käytävä ilmi, miksi $\dfrac1{f(x)}$ on määritelty, kun $x$ on lähellä kohtaa $c$.

## Marking guidelines

Answer: with ε0 = |L|/2 get δ1 such that |f(x)| > |L|/2 for 0 < |x-c| < δ1; then |1/f - 1/L| = |f-L|/(|f||L|) < 2|f-L|/L^2; with δ2 for ε·L^2/2, δ = min(δ1, δ2).
3 p: the lower bound |f(x)| > |L|/2 near c, from the definition with a specific ε (reverse triangle inequality), which also shows f(x) ≠ 0.
3 p: the identity |1/f(x) - 1/L| = |f(x)-L|/(|f(x)||L|).
3 p: the estimate < 2|f(x)-L|/L^2 using the lower bound.
3 p: δ = min(δ1, δ2) with δ2 from ε L^2/2, and the conclusion for every ε. Assuming f(x) ≠ 0 without proof: max 9 p.

## Answer
