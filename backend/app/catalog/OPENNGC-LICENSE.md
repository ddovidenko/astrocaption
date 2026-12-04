# names.json and collections.json — derived from OpenNGC

`names.json` and the Messier and Caldwell lists of `collections.json` are generated from the
OpenNGC database
(<https://github.com/mattiaverga/OpenNGC>, © Mattia Verga and contributors), which is
licensed under the Creative Commons Attribution-ShareAlike 4.0 International licence
(CC BY-SA 4.0, <https://creativecommons.org/licenses/by-sa/4.0/>).

`names.json` keeps only object designations and common names (Messier and Caldwell numbers,
Collinder/Melotte/Trumpler/Sharpless/LBN/LDN/Barnard and similar identifiers, and popular
names) and each object's type folded into galaxy, nebula or cluster. `collections.json` keeps,
for the 110 Messier and 109 Caldwell objects, OpenNGC's type, common name, constellation, J2000
position, size and magnitude. Four of the five supplement rows of `objects.json` (M 40, M 45,
C 14, C 41) take their position, and three their size, from OpenNGC's addendum. All of these
are distributed under CC BY-SA 4.0. The rest of AstroCaption is MIT licensed; the two are
independent works packaged together.

Regenerate with `make names-catalog`, `make objects-catalog` and `make collections-catalog`.
