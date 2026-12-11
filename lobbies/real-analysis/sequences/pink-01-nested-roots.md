---
desq: 1
lobby: real-analysis
topic: sequences
level: pink
gradingMode: drill
subject: Mathematics (long)
source: P2 Real analysis · Sequences
maxPoints: 12
---

# Nested roots

## Task (EN)

Let $a_1=1$ and $a_{n+1}=\sqrt{2+a_n}$. Prove that $(a_n)$ converges and find its limit.

You may use the monotone convergence theorem (a bounded monotone sequence converges), which rests on the completeness of $\mathbb R$.

## Task (FI)

Olkoon $a_1=1$ ja $a_{n+1}=\sqrt{2+a_n}$. Todista, että $(a_n)$ suppenee, ja määritä sen raja-arvo.

Saat käyttää monotonisen jonon suppenemislausetta (rajoitettu monotoninen jono suppenee), joka perustuu joukon $\mathbb R$ täydellisyyteen.

## Marking guidelines

Answer: by induction 0 < a_n < 2 and a_{n+1} > a_n (a_{n+1}^2 - a_n^2 = (2-a_n)(1+a_n) > 0); so a_n → L, and L = sqrt(2+L), L ≥ 0, gives L = 2.
3 p: bounded above by 2, by induction with the step shown.
3 p: increasing, with a valid reason (the factorisation, or induction).
2 p: convergence from the theorem, named.
3 p: passing to the limit in a_{n+1} = sqrt(2+a_n) (continuity of sqrt, or a_{n+1} also tends to L), and L^2 - L - 2 = 0.
1 p: L = -1 rejected because a_n > 0. Solving L = sqrt(2+L) before proving convergence: max 4 p.

## Answer
