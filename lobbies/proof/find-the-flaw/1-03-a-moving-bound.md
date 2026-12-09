---
desq: 1
lobby: proof
topic: find-the-flaw
level: 1
gradingMode: drill
subject: Mathematics (long)
source: Proof and logic · Find the flaw
maxPoints: 6
---

# A moving bound

## Task (EN)

A student finds the minimum of $f(x)=x+\dfrac9x$ for $x>0$ like this:

"Since $x^2+9\ge 3x^2$ near the minimum, $f(x)=\dfrac{x^2+9}{x}\ge 3x$, with equality when $x^2+9=3x^2$, i.e. $x=\dfrac{3\sqrt2}{2}$, which is where the minimum is."

Explain what goes wrong, and give the correct minimum with a correct argument.

## Task (FI)

Opiskelija etsii funktion $f(x)=x+\dfrac9x$ pienimmän arvon, kun $x>0$, näin:

"Koska $x^2+9\ge 3x^2$ minimin lähellä, niin $f(x)=\dfrac{x^2+9}{x}\ge 3x$, ja yhtäsuuruus pätee, kun $x^2+9=3x^2$ eli $x=\dfrac{3\sqrt2}{2}$, jossa minimi siis on."

Selitä, mikä menee vikaan, ja anna oikea pienin arvo oikein perusteltuna.

## Marking guidelines

Answer: two flaws: x^2+9 ≥ 3x^2 is only true for x ≤ 3/sqrt2, and the bound 3x depends on x, so where it touches f says nothing about the minimum (f(3/sqrt2) ≈ 6.36 > 6). Correct: x + 9/x ≥ 2sqrt9 = 6, equality iff x = 9/x ⇔ x = 3; minimum 6 at x = 3.
2 p: the flaw: the bound depends on x (and is not even valid for all x > 0), so its equality point is not the minimum.
2 p: AM-GM with the constant product x·(9/x) = 9.
2 p: equality case and the value 6 at x = 3.

## Answer
