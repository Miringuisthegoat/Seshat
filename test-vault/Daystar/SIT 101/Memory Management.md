---
tags: [SIT101, Memory]
course: SIT 101
---
# Memory Management

The operating system decides which processes get which parts of RAM. See also [[Virtual Memory]] and [[Processes]].

## Paging
Paging divides memory into fixed-sized blocks called pages. Physical memory is split into frames of the same size, and a page table maps pages to frames.

## Segmentation
Segmentation divides a program into logical units such as code, stack and heap. Segments vary in size.

## Fragmentation
- Internal fragmentation: wasted space inside an allocated block.
- External fragmentation: free memory split into small unusable gaps.
