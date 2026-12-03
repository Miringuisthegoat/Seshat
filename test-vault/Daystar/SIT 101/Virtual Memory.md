---
tags: [SIT101, Memory]
course: SIT 101
---
# Virtual Memory

Virtual memory lets a process use more memory than is physically installed by keeping some pages on disk.

## Page faults
A page fault occurs when a process accesses a page that is not currently in RAM. The OS loads it from disk, possibly evicting another page.

## Page replacement
Common algorithms: FIFO, LRU (least recently used) and Optimal. LRU approximates optimal by evicting the page unused for the longest time.

## Thrashing
Thrashing happens when the system spends more time swapping pages than executing processes.
