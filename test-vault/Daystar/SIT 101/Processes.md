---
tags: [SIT101, Processes]
course: SIT 101
---
# Processes

A process is a program in execution. Each has its own address space, registers and a process control block (PCB).

## Process states
New, Ready, Running, Waiting, Terminated.

## Scheduling
The scheduler picks the next ready process. Round robin gives each process a fixed time quantum; shortest-job-first minimises average waiting time but can starve long jobs.
