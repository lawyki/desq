---
desq: 1
lobby: proof
topic: induction
level: pink
gradingMode: drill
subject: Mathematics (long)
source: Proof and logic · Induction
maxPoints: 12
---

# 2ⁿ beats n²

## Task (EN)

Prove that $2^n\ge n^2$ for every integer $n\ge4$. Then check which $n$ between $1$ and $3$ also satisfy it, and explain why the induction cannot start at $n=3$.

## Task (FI)

Todista, että $2^n\ge n^2$ kaikilla kokonaisluvuilla $n\ge4$. Tarkista sitten, mitkä luvut $1$–$3$ myös toteuttavat sen, ja selitä, miksi induktio ei voi alkaa luvusta $n=3$.

## Marking guidelines

Answer: base 16 ≥ 16. Step: 2^(n+1) ≥ 2n^2 ≥ (n+1)^2 because n^2-2n-1 ≥ 0 for n ≥ 3. Also true for n = 1, 2 (2 ≥ 1, 4 ≥ 4), false for n = 3 (8 < 9), so n = 3 cannot be a base case.
3 p: base n = 4.
5 p: the step with the auxiliary inequality 2n^2 ≥ (n+1)^2 proved for n ≥ 4.
4 p: n = 1, 2, 3 checked and the reason a base at 3 fails (the claim itself is false there).

## Answer
