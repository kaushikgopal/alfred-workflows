/**
 * Pure TypeScript Double Metaphone encoder (based on Lawrence Philips' algorithm)
 * plus Levenshtein edit distance for ranking phonetic candidates offline.
 */

const VOWELS = new Set(["A", "E", "I", "O", "U", "Y"]);
const DEFAULT_MAX_LENGTH = 6;

function isVowel(ch: string | undefined): boolean {
  return ch !== undefined && VOWELS.has(ch);
}

function isSlavoGermanic(word: string): boolean {
  return (
    word.includes("W") ||
    word.includes("K") ||
    word.includes("CZ") ||
    word.includes("WITZ")
  );
}

function matchesAny(word: string, start: number, candidates: readonly string[]): boolean {
  if (start < 0) return false;
  for (const cand of candidates) {
    if (word.startsWith(cand, start)) return true;
  }
  return false;
}

/**
 * Encodes an English word into [primary, secondary] Double Metaphone keys.
 */
export function doubleMetaphone(
  rawInput: string,
  maxLength: number = DEFAULT_MAX_LENGTH,
): readonly [string, string] {
  const cleaned = rawInput.toUpperCase().replace(/[^A-Z]/g, "");
  if (!cleaned) return ["", ""];

  const length = cleaned.length;
  const last = length - 1;
  const padded = `${cleaned}      `;
  const slavoGermanic = isSlavoGermanic(cleaned);

  let primary = "";
  let secondary = "";
  let current = 0;

  const add = (p: string, s: string = p): void => {
    primary += p;
    secondary += s;
  };

  // Skip silent initial letters
  if (matchesAny(padded, 0, ["GN", "KN", "PN", "WR", "PS"])) {
    current += 1;
  }

  // Initial X is pronounced Z/S ("xylophone")
  if (padded[0] === "X") {
    add("S");
    current += 1;
  }

  while (current < length && (primary.length < maxLength || secondary.length < maxLength)) {
    const ch = padded[current];

    switch (ch) {
      case "A":
      case "E":
      case "I":
      case "O":
      case "U":
      case "Y":
        if (current === 0) add("A");
        current += 1;
        break;

      case "B":
        add("P");
        current += padded[current + 1] === "B" ? 2 : 1;
        break;

      case "C":
        if (
          current > 1 &&
          !isVowel(padded[current - 2]) &&
          matchesAny(padded, current - 1, ["ACH"]) &&
          padded[current + 2] !== "I" &&
          (padded[current + 2] !== "E" || matchesAny(padded, current - 2, ["BACHER", "MACHER"]))
        ) {
          add("K");
          current += 2;
        } else if (current === 0 && matchesAny(padded, 0, ["CAESAR"])) {
          add("S");
          current += 2;
        } else if (matchesAny(padded, current, ["CHIA"])) {
          add("K");
          current += 2;
        } else if (matchesAny(padded, current, ["CH"])) {
          if (current > 0 && matchesAny(padded, current, ["CHAE"])) {
            add("K", "X");
            current += 2;
          } else if (
            current === 0 &&
            (matchesAny(padded, 1, ["HARAC", "HARIS"]) ||
              matchesAny(padded, 1, ["HOR", "HYM", "HIA", "HEM"])) &&
            !matchesAny(padded, 0, ["CHORE"])
          ) {
            add("K");
            current += 2;
          } else if (
            matchesAny(padded, 0, ["VAN ", "VON ", "SCH"]) ||
            matchesAny(padded, current - 2, ["ORCHES", "ARCHIT", "ORCHID"]) ||
            matchesAny(padded, current + 2, ["T", "S"]) ||
            ((matchesAny(padded, current - 1, ["A", "O", "U", "E"]) || current === 0) &&
              matchesAny(padded, current + 2, ["L", "R", "N", "M", "B", "H", "F", "V", "W", " "]))
          ) {
            add("K");
            current += 2;
          } else {
            if (current > 0) {
              if (matchesAny(padded, 0, ["MC"])) {
                add("K");
              } else {
                add("X", "K");
              }
            } else {
              add("X");
            }
            current += 2;
          }
        } else if (matchesAny(padded, current, ["CZ"]) && !matchesAny(padded, current - 2, ["WICZ"])) {
          add("S", "X");
          current += 2;
        } else if (matchesAny(padded, current + 1, ["CIA"])) {
          add("X");
          current += 3;
        } else if (matchesAny(padded, current, ["CC"]) && !(current === 1 && padded[0] === "M")) {
          if (matchesAny(padded, current + 2, ["I", "E", "H"]) && !matchesAny(padded, current + 2, ["HU"])) {
            if (
              (current === 1 && padded[0] === "A") ||
              matchesAny(padded, current - 1, ["UCCEE", "UCCES"])
            ) {
              add("KS");
            } else {
              add("X");
            }
            current += 3;
          } else {
            add("K");
            current += 2;
          }
        } else if (matchesAny(padded, current, ["CK", "CG", "CQ"])) {
          add("K");
          current += 2;
        } else if (matchesAny(padded, current, ["CI", "CE", "CY"])) {
          if (matchesAny(padded, current, ["CIO", "CIE", "CIA"])) {
            add("S", "X");
          } else {
            add("S");
          }
          current += 2;
        } else {
          add("K");
          if (matchesAny(padded, current + 1, [" C", " Q", " G"])) {
            current += 3;
          } else if (
            matchesAny(padded, current + 1, ["C", "K", "Q"]) &&
            !matchesAny(padded, current + 1, ["CE", "CI"])
          ) {
            current += 2;
          } else {
            current += 1;
          }
        }
        break;

      case "D":
        if (matchesAny(padded, current, ["DG"])) {
          if (matchesAny(padded, current + 2, ["I", "E", "Y"])) {
            add("J");
            current += 3;
          } else {
            add("TK");
            current += 2;
          }
        } else if (matchesAny(padded, current, ["DT", "DD"])) {
          add("T");
          current += 2;
        } else {
          add("T");
          current += 1;
        }
        break;

      case "F":
        add("F");
        current += padded[current + 1] === "F" ? 2 : 1;
        break;

      case "G":
        if (padded[current + 1] === "H") {
          if (current > 0 && !isVowel(padded[current - 1])) {
            add("K");
            current += 2;
          } else if (current === 0) {
            if (padded[current + 2] === "I") {
              add("J");
            } else {
              add("K");
            }
            current += 2;
          } else if (
            (current > 1 && matchesAny(padded, current - 2, ["B", "H", "D"])) ||
            (current > 2 && matchesAny(padded, current - 3, ["B", "H", "D"])) ||
            (current > 3 && matchesAny(padded, current - 4, ["B", "H"]))
          ) {
            current += 2;
          } else {
            if (
              current > 2 &&
              padded[current - 1] === "U" &&
              matchesAny(padded, current - 3, ["C", "G", "L", "R", "T"])
            ) {
              add("F");
            } else if (current > 0 && padded[current - 1] !== "I") {
              // Handle common "-ough" = F words (enough, tough, rough, cough, trough)
              if (
                current >= 2 &&
                padded[current - 2] === "O" &&
                padded[current - 1] === "U" &&
                current + 1 === last
              ) {
                add("F", "");
              } else if (current + 1 < last && padded[current + 2] === "M") {
                // Silent GH before M ("phlegm")
              } else {
                add("K", "");
              }
            }
            current += 2;
          }
        } else if (padded[current + 1] === "N") {
          if (current === 1 && isVowel(padded[0]) && !slavoGermanic) {
            add("KN", "N");
          } else if (!matchesAny(padded, current + 2, ["EY"]) && padded[current + 1] !== "Y" && !slavoGermanic) {
            add("N", "KN");
          } else {
            add("KN");
          }
          current += 2;
        } else if (matchesAny(padded, current + 1, ["LI"]) && !slavoGermanic) {
          add("KL", "L");
          current += 2;
        } else if (
          current === 0 &&
          (padded[current + 1] === "Y" ||
            matchesAny(padded, current + 1, ["ES", "EP", "EB", "EL", "EY", "IB", "IL", "IN", "IE", "EI", "ER"]))
        ) {
          add("K", "J");
          current += 2;
        } else if (
          (matchesAny(padded, current + 1, ["ER"]) || padded[current + 1] === "Y") &&
          !matchesAny(padded, 0, ["DANGER", "RANGER", "MANGER"]) &&
          !matchesAny(padded, current - 1, ["E", "I", "RGY", "OGY"])
        ) {
          add("K", "J");
          current += 2;
        } else if (
          matchesAny(padded, current + 1, ["E", "I", "Y"]) ||
          matchesAny(padded, current - 1, ["AGGI", "OGGI"])
        ) {
          if (matchesAny(padded, 0, ["VAN ", "VON ", "SCH"]) || matchesAny(padded, current + 1, ["ET"])) {
            add("K");
          } else if (matchesAny(padded, current + 1, ["IER"])) {
            add("J");
          } else {
            add("J", "K");
          }
          current += 2;
        } else if (padded[current + 1] === "M" && current + 1 === last) {
          // Silent G before final M ("phlegm", "diaphragm", "paradigm")
          add("", "K");
          current += 1;
        } else {
          add("K");
          current += padded[current + 1] === "G" ? 2 : 1;
        }
        break;

      case "H":
        if ((current === 0 || isVowel(padded[current - 1])) && isVowel(padded[current + 1])) {
          add("H");
          current += 2;
        } else {
          current += 1;
        }
        break;

      case "J":
        if (matchesAny(padded, current, ["JOSE"]) || matchesAny(padded, 0, ["SAN "])) {
          if ((current === 0 && padded[4] === " ") || matchesAny(padded, 0, ["SAN "])) {
            add("H");
          } else {
            add("J", "H");
          }
          current += 1;
        } else {
          if (current === 0 && !matchesAny(padded, current, ["JOSE"])) {
            add("J", "A");
          } else if (
            isVowel(padded[current - 1]) &&
            !slavoGermanic &&
            (padded[current + 1] === "A" || padded[current + 1] === "O")
          ) {
            add("J", "H");
          } else if (current === last) {
            add("J", " ");
          } else if (
            !matchesAny(padded, current + 1, ["L", "T", "K", "S", "N", "M", "B", "Z"]) &&
            !matchesAny(padded, current - 1, ["S", "K", "L"])
          ) {
            add("J");
          }
          current += padded[current + 1] === "J" ? 2 : 1;
        }
        break;

      case "K":
        add("K");
        current += padded[current + 1] === "K" ? 2 : 1;
        break;

      case "L":
        if (padded[current + 1] === "L") {
          if (
            (current === length - 3 && matchesAny(padded, current - 1, ["ILLO", "ILLA", "ALLE"])) ||
            ((matchesAny(padded, last - 1, ["AS", "OS"]) || matchesAny(padded, last, ["A", "O"])) &&
              matchesAny(padded, current - 1, ["ALLE"]))
          ) {
            add("L", "");
            current += 2;
            break;
          }
          current += 2;
        } else {
          current += 1;
        }
        add("L");
        break;

      case "M":
        add("M");
        if (
          (matchesAny(padded, current - 1, ["UMB"]) &&
            (current + 1 === last || matchesAny(padded, current + 2, ["ER"]))) ||
          padded[current + 1] === "M"
        ) {
          current += 2;
        } else {
          current += 1;
        }
        break;

      case "N":
        add("N");
        current += padded[current + 1] === "N" ? 2 : 1;
        break;

      case "P":
        if (padded[current + 1] === "H") {
          add("F");
          current += 2;
        } else {
          add("P");
          current += matchesAny(padded, current + 1, ["P", "B"]) ? 2 : 1;
        }
        break;

      case "Q":
        add("K");
        current += padded[current + 1] === "Q" ? 2 : 1;
        break;

      case "R":
        if (
          current === last &&
          !slavoGermanic &&
          matchesAny(padded, current - 2, ["IE"]) &&
          !matchesAny(padded, current - 4, ["ME", "MA"])
        ) {
          add("", "R");
        } else {
          add("R");
        }
        current += padded[current + 1] === "R" ? 2 : 1;
        break;

      case "S":
        if (matchesAny(padded, current - 1, ["ISL", "YSL"])) {
          current += 1;
        } else if (current === 0 && matchesAny(padded, 0, ["SUGAR"])) {
          add("X", "S");
          current += 1;
        } else if (matchesAny(padded, current, ["SH"])) {
          if (matchesAny(padded, current + 1, ["HEIM", "HOEK", "HOLM", "HOLZ"])) {
            add("S");
          } else {
            add("X");
          }
          current += 2;
        } else if (matchesAny(padded, current, ["SIO", "SIA"]) || matchesAny(padded, current, ["SIAN"])) {
          if (!slavoGermanic) {
            add("S", "X");
          } else {
            add("S");
          }
          current += 3;
        } else if (
          (current === 0 && matchesAny(padded, current + 1, ["M", "N", "L", "W"])) ||
          padded[current + 1] === "Z"
        ) {
          add("S", "X");
          current += padded[current + 1] === "Z" ? 2 : 1;
        } else if (matchesAny(padded, current, ["SC"])) {
          if (padded[current + 2] === "H") {
            if (matchesAny(padded, current + 3, ["OO", "ER", "EN", "UY", "ED", "EM"])) {
              if (matchesAny(padded, current + 3, ["ER", "EN"])) {
                add("X", "SK");
              } else {
                add("SK");
              }
            } else if (current === 0 && !isVowel(padded[3]) && padded[3] !== "W") {
              add("X", "S");
            } else {
              add("X");
            }
          } else if (matchesAny(padded, current + 2, ["I", "E", "Y"])) {
            add("S");
          } else {
            add("SK");
          }
          current += 3;
        } else {
          if (current === last && matchesAny(padded, current - 2, ["AI", "OI"])) {
            add("", "S");
          } else {
            add("S");
          }
          current += matchesAny(padded, current + 1, ["S", "Z"]) ? 2 : 1;
        }
        break;

      case "T":
        if (matchesAny(padded, current, ["TION"]) || matchesAny(padded, current, ["TIA", "TCH"])) {
          add("X");
          current += 3;
        } else if (matchesAny(padded, current, ["TH", "TTH"])) {
          if (matchesAny(padded, current + 2, ["OM", "AM"]) || matchesAny(padded, 0, ["VAN ", "VON ", "SCH"])) {
            add("T");
          } else {
            add("0", "T");
          }
          current += 2;
        } else {
          add("T");
          current += matchesAny(padded, current + 1, ["T", "D"]) ? 2 : 1;
        }
        break;

      case "V":
        add("F");
        current += padded[current + 1] === "V" ? 2 : 1;
        break;

      case "W":
        if (matchesAny(padded, current, ["WR"])) {
          add("R");
          current += 2;
        } else if (current === 0 && (isVowel(padded[current + 1]) || matchesAny(padded, current, ["WH"]))) {
          if (isVowel(padded[current + 1])) {
            add("A", "F");
          } else {
            add("A");
          }
          current += 1;
        } else if (
          (current === last && isVowel(padded[current - 1])) ||
          matchesAny(padded, current - 1, ["EWSKI", "EWSKY", "OWSKI", "OWSKY"]) ||
          matchesAny(padded, 0, ["SCH"])
        ) {
          add("", "F");
          current += 1;
        } else if (matchesAny(padded, current, ["WICZ", "WITZ"])) {
          add("TS", "FX");
          current += 4;
        } else {
          current += 1;
        }
        break;

      case "X":
        if (
          !(
            current === last &&
            (matchesAny(padded, current - 3, ["IAU", "EAU"]) || matchesAny(padded, current - 2, ["AU", "OU"]))
          )
        ) {
          add("KS");
        }
        current += matchesAny(padded, current + 1, ["C", "X"]) ? 2 : 1;
        break;

      case "Z":
        if (padded[current + 1] === "H") {
          add("J");
          current += 2;
        } else if (
          matchesAny(padded, current + 1, ["ZO", "ZI", "ZA"]) ||
          (slavoGermanic && current > 0 && padded[current - 1] !== "T")
        ) {
          add("S", "TS");
          current += padded[current + 1] === "Z" ? 2 : 1;
        } else {
          add("S");
          current += padded[current + 1] === "Z" ? 2 : 1;
        }
        break;

      default:
        current += 1;
        break;
    }
  }

  return [primary.trim().slice(0, maxLength), secondary.trim().slice(0, maxLength)];
}

/**
 * Standard Levenshtein edit distance between two lowercase strings.
 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[b.length];
}
