# Icon source

`drift-bird-1024.png` is the master artwork every icon in the parent
directory is derived from. Keep it here rather than in the project root: it
is the one file that has to survive, because regenerating the set from a
resized copy would compound the resampling.

The tile occupies 820x820 of the 1024 canvas, centred, with a 102px
transparent margin. The generated icons are cropped to that 820 square so
they fill their canvas — an icon carrying the margin renders visibly smaller
than its neighbours in the taskbar.

Sizes produced: 30, 32, 44, 50, 71, 89, 107, 128, 142, 150, 256, 284, 310,
512 as PNGs, plus icon.ico (16/24/32/48/64/128/256) and icon.icns. No 1024
slot in the .icns — the master's tile is 820px, so it could only be filled
by upscaling.
