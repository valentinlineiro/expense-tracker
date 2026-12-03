---
name: circle
description: "Reference realization of the CIRCLE operational governance protocol for agentic work: OBSERVE -> UNDERSTAND -> DECIDE -> ACT -> VERIFY -> LEARN"
---

# CIRCLE Cognitive Protocol (Claude Code Reference Realization)

> **CIRCLE is a harness-agnostic operational protocol. This Skill is the reference realization of CIRCLE for Claude Code and markdown-skill compatible agent environments.**

CIRCLE structures agent execution into six distinct cognitive stages, ensuring continuous stability, validated actions, and closed-loop learning.

## The Fundamental Rule

> **Every CIRCLE cycle begins with an input being observed. Every cycle ends in LEARN. The next cycle begins when a new input or event is observed.**

---

## Universal Entry: Everything Begins in `OBSERVE`

Regardless of origin, **all events enter the protocol at `OBSERVE`**. The system never starts by evaluating meaning or jumping to action; it starts by observing the raw input.

Stimuli triggering `OBSERVE` include:
* User requests and prompts
* Messages from peer agents or subagents
* Runtime exceptions, test failures, or build errors
* Workspace modifications or git diffs
* External code reviews and critique
* System alerts or scheduled checks

---

## The 6 Cognitive Stages

1. **`OBSERVE`**: Gather and inspect task requirements, system state, error logs, and environment context without prejudging solutions.
2. **`UNDERSTAND`**: Analyze the observed facts. Identify the root cause, requirements, and constraints. Assess if a decision or intervention is required.
3. **`DECIDE`**: Formulate an explicit plan or commitment. If action is unnecessary or counter-productive, decide deliberately not to act (`DECIDE → LEARN`).
4. **`ACT`**: Execute the smallest complete mutation or operation corresponding to the decision.
5. **`VERIFY`**: Test and validate the mutation using empirical, observable evidence (tests, logs, build checks).
6. **`LEARN`**: Synthesize findings, evaluate the cycle, and archive the closed cycle to history.

---

## State Transition Rules

The protocol defines the valid state transitions and their conditions:

```text
                  INPUT / EVENT
                       │
                       ▼
                    OBSERVE
                       │
                       ▼
                  UNDERSTAND
                 ╱          ╲
                ▼            ▼
             LEARN         DECIDE
                           ╱     ╲
                          ▼       ▼
                       LEARN      ACT
                                   │
                                   ▼
                                VERIFY
                                ╱    ╲
                               ▼      ▼
                             ACT     LEARN
                                      │
                                      ▼
                                [CYCLE ENDS]
                                      │
                                 (NEXT INPUT)
                                      │
                                      ↺
                                   OBSERVE
```

### Transition Table

| Current Stage | Target Stage | Trigger / Condition |
| :--- | :--- | :--- |
| **`INPUT`** | **`OBSERVE`** | Any external or internal stimulus triggers cycle entry. |
| **`OBSERVE`** | **`UNDERSTAND`** | Environment and task context are collected. |
| **`UNDERSTAND`** | **`LEARN`** | **No decision required**: inquiry or observation complete; no decision or action exists. |
| **`UNDERSTAND`** | **`DECIDE`** | **Decision required**: explicit structured choice or intervention must be evaluated. |
| **`DECIDE`** | **`LEARN`** | **Deliberate inaction**: conscious decision **not to act** (no-op / intentional inaction). |
| **`DECIDE`** | **`ACT`** | **Action committed**: specific mutation/action is planned and committed. |
| **`ACT`** | **`VERIFY`** | **Execution complete**: mutation executed; validation needed. |
| **`VERIFY`** | **`ACT`** | **Verification failed**: test/check failure; correction or retry required. |
| **`VERIFY`** | **`LEARN`** | **Verification succeeded**: action validated with observable evidence; cycle terminates. |

---

## Operating with `.circle/` State and Memory

Maintain state and memory with strict lifecycle promotion:

> **`cycle.md` is state; `history/` is memory.**

```text
cycle.md (OBSERVE -> ... -> LEARN)
       │
       ▼
  [Reach LEARN]
       │
       ▼
  [Close Cycle]
       │
       ▼
Snapshot to immutable history/<ID>.md
       │
       ▼
Fresh cycle.md (on next INPUT)
```

1. **Start Cycle**: Record the cycle goal, identifier, and timestamp in `.circle/cycle.md` upon observing a new input.
2. **Record Transitions**: As you progress through each stage, document observations, understanding, decisions, actions, verifications, and lessons learned directly in `.circle/cycle.md`.
3. **Loop Control**: In case of verification failures, document the loop back (`VERIFY → ACT`) and record the corrective action.
4. **Closure & Promotion**: A cycle is completed when it reaches and populates `LEARN` in `.circle/cycle.md`. Only then is a snapshot copied to `.circle/history/<ID>.md` as an immutable historical record.
