const adjectives = [
  "bold", "brave", "bright", "brisk", "calm", "clever", "cosmic", "crisp",
  "daring", "eager", "fair", "fancy", "fierce", "gentle", "golden", "grand",
  "happy", "hidden", "icy", "jolly", "keen", "lively", "lucky", "merry",
  "mighty", "misty", "noble", "odd", "plucky", "proud", "quick", "quiet",
  "rapid", "rusty", "secret", "sharp", "silent", "sleek", "sly", "snowy",
  "solar", "spry", "steady", "stormy", "sunny", "swift", "tiny", "vivid",
  "wild", "witty",
];

const nouns = [
  "badger", "bear", "cedar", "comet", "crane", "eagle", "ember", "falcon",
  "ferret", "finch", "fox", "gecko", "heron", "ibis", "jackal", "kite",
  "lark", "lemur", "lion", "lynx", "marten", "moth", "newt", "otter",
  "owl", "panda", "pelican", "pike", "plover", "puma", "quail", "raven",
  "robin", "sage", "seal", "shrike", "snail", "sparrow", "squid", "stork",
  "thrush", "tiger", "trout", "viper", "walrus", "wasp", "weasel", "whale",
  "wolf", "wren",
];

export function generateName(id: number): string {
  const i = id - 1; // IDs start at 1
  const a = adjectives[i % adjectives.length];
  const n = nouns[Math.floor(i / adjectives.length) % nouns.length];
  return `${a}_${n}`;
}
