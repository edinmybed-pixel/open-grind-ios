// Boring phone contacts. A name says nothing about the guy; it only has to stay his.
const FIRST = ["Greg", "Tony", "Paul", "Rick", "Dan", "Steve", "Mark", "Jeff", "Gary", "Frank", "Bill", "Carl", "Ron", "Doug", "Ken", "Larry", "Phil", "Walt", "Neil", "Ray", "Bruce", "Glenn", "Hank", "Joe", "Keith", "Lou", "Marty", "Norm", "Pete", "Roger", "Stan", "Ted", "Vince", "Wayne", "Artie", "Barry", "Chuck", "Dennis", "Earl", "Fred"] as const;
const LAST = ["HVAC", "Tires", "Storage Unit", "Roofing", "Drywall", "Plumbing", "Oil Change", "Pest Control", "Gutters", "Carpet", "Electric", "Insurance", "Locksmith", "Movers", "Painting", "Landscaping", "Appliances", "Garage Door", "Pool Service", "Flooring", "Windows", "Towing", "Accounting", "Auto Glass", "Handyman", "Tile", "Fencing", "Pressure Wash", "Dry Cleaner", "Hardware"] as const;
export const DECOY_COLORS = ["#5b6b7f", "#7a6455", "#5f7566", "#75607a", "#6b6b6b", "#58707a", "#7a5b5b", "#66705a"] as const;

export function decoyHash(key: string): number {
	let hash = 2_166_136_261;
	for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16_777_619) >>> 0;
	return hash;
}
export function pickDecoy(key: string, taken: ReadonlySet<string>): string {
	const count = FIRST.length * LAST.length;
	const start = decoyHash(key) % count;
	// Two Gregs in one inbox is confusing, so reuse a first name only once they have all been used.
	const used = new Set([...taken].map((name) => name.split(" ")[0]));
	const fresh = FIRST.some((first) => !used.has(first));
	for (let step = 0; step < count; step++) {
		const n = (start + step * 41) % count;
		const name = `${FIRST[n % FIRST.length]} ${LAST[Math.floor(n / FIRST.length)]}`;
		if (!taken.has(name) && (!fresh || !used.has(FIRST[n % FIRST.length]))) return name;
	}
	return `Contact ${start}`;
}
export function initials(name: string): string {
	return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]!.toUpperCase()).join("") || "?";
}
