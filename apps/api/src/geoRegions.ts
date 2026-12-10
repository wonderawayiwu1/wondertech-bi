/**
 * Region resolution for map visuals: maps location values in the data (e.g. UK local-authority districts) to the
 * region names of a map pack shipped with the web app (apps/web/public/geo). Power BI does this with Bing geocoding;
 * WonderTech does it offline with exact-name matching plus curated lookups, so maps also work in offline exports.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface MapPack {
  id: string;
  label: string;
  regions: string[];
}

let packsCache: MapPack[] | null = null;

export function loadMapPacksForApi(): MapPack[] {
  if (packsCache) return packsCache;
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const dir of ['../../web/dist/geo', '../../web/public/geo']) {
    try {
      const m = JSON.parse(fs.readFileSync(path.resolve(here, dir, 'manifest.json'), 'utf8'));
      packsCache = Array.isArray(m.maps) ? m.maps : [];
      return packsCache!;
    } catch {
      // try the next location
    }
  }
  return [];
}

/** Same normalisation the web map uses: lower case, "&" = "and", letters and digits only. */
export const normRegionName = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '');

/**
 * UK local-authority districts (incl. pre-2009 districts and common spellings found in DfT road-safety data)
 * -> the region they sit in on the "united_kingdom_states" map pack (counties / unitary authorities).
 */
const UK_DISTRICT_TO_REGION: Record<string, string> = {
  'Aberdeen City': 'Aberdeen',
  Adur: 'West Sussex',
  Allerdale: 'Cumbria',
  Alnwick: 'Northumberland',
  'Amber Valley': 'Derbyshire',
  Arun: 'West Sussex',
  Ashfield: 'Nottinghamshire',
  Ashford: 'Kent',
  'Aylesbury Vale': 'Buckinghamshire',
  Babergh: 'Suffolk',
  'Barrow-in-Furness': 'Cumbria',
  Basildon: 'Essex',
  'Basingstoke and Deane': 'Hampshire',
  Bassetlaw: 'Nottinghamshire',
  'Berwick-upon-Tweed': 'Northumberland',
  Blaby: 'Leicestershire',
  'Blaeu Gwent': 'Blaenau Gwent',
  'Blyth Valley': 'Northumberland',
  Bolsover: 'Derbyshire',
  Boston: 'Lincolnshire',
  Braintree: 'Essex',
  Breckland: 'Norfolk',
  Brentwood: 'Essex',
  Bridgnorth: 'Shropshire',
  'Bristol, City of': 'Bristol',
  Broadland: 'Norfolk',
  Bromsgrove: 'Worcestershire',
  Broxbourne: 'Hertfordshire',
  Broxtowe: 'Nottinghamshire',
  Burnley: 'Lancashire',
  Cambridge: 'Cambridgeshire',
  'Cannock Chase': 'Staffordshire',
  Canterbury: 'Kent',
  Caradon: 'Cornwall',
  Carlisle: 'Cumbria',
  Carrick: 'Cornwall',
  'Castle Morpeth': 'Northumberland',
  'Castle Point': 'Essex',
  Charnwood: 'Leicestershire',
  Chelmsford: 'Essex',
  Cheltenham: 'Gloucestershire',
  Cherwell: 'Oxfordshire',
  Chester: 'Cheshire West and Chester',
  'Chester-le-Street': 'Durham',
  Chesterfield: 'Derbyshire',
  Chichester: 'West Sussex',
  Chiltern: 'Buckinghamshire',
  Chorley: 'Lancashire',
  Christchurch: 'Dorset',
  'City of London': 'City',
  Clackmannshire: 'Clackmannanshire',
  Colchester: 'Essex',
  Congleton: 'Cheshire East',
  Copeland: 'Cumbria',
  Corby: 'Northamptonshire',
  Cotswold: 'Gloucestershire',
  'County Durham': 'Durham',
  Craven: 'North Yorkshire',
  Crawley: 'West Sussex',
  'Crewe and Nantwich': 'Cheshire East',
  'Crewe and ntwich': 'Cheshire East',
  Dacorum: 'Hertfordshire',
  Dartford: 'Kent',
  Daventry: 'Northamptonshire',
  'Derbyshire Dales': 'Derbyshire',
  Derwentside: 'Durham',
  Dover: 'Kent',
  'Dundee City': 'Dundee',
  Easington: 'Durham',
  'East Cambridgeshire': 'Cambridgeshire',
  'East Devon': 'Devon',
  'East Dorset': 'Dorset',
  'East Hampshire': 'Hampshire',
  'East Hertfordshire': 'Hertfordshire',
  'East Lindsey': 'Lincolnshire',
  'East Northamptonshire': 'Northamptonshire',
  'East Staffordshire': 'Staffordshire',
  Eastbourne: 'East Sussex',
  Eastleigh: 'Hampshire',
  Eden: 'Cumbria',
  'Edinburgh, City of': 'Edinburgh',
  'Ellesmere Port and Neston': 'Cheshire West and Chester',
  Elmbridge: 'Surrey',
  'Epping Forest': 'Essex',
  'Epsom and Ewell': 'Surrey',
  Erewash: 'Derbyshire',
  Exeter: 'Devon',
  Fareham: 'Hampshire',
  Fenland: 'Cambridgeshire',
  'Forest Heath': 'Suffolk',
  'Forest of Dean': 'Gloucestershire',
  Fylde: 'Lancashire',
  Gedling: 'Nottinghamshire',
  'Glasgow City': 'Glasgow',
  Gloucester: 'Gloucestershire',
  Gosport: 'Hampshire',
  Gravesham: 'Kent',
  'Great Yarmouth': 'Norfolk',
  Guildford: 'Surrey',
  Hambleton: 'North Yorkshire',
  Harborough: 'Leicestershire',
  Harlow: 'Essex',
  Harrogate: 'North Yorkshire',
  Hart: 'Hampshire',
  Hastings: 'East Sussex',
  Havant: 'Hampshire',
  'Herefordshire, County of': 'Herefordshire',
  Hertsmere: 'Hertfordshire',
  'High Peak': 'Derbyshire',
  'Hinckley and Bosworth': 'Leicestershire',
  Horsham: 'West Sussex',
  Huntingdonshire: 'Cambridgeshire',
  Hyndburn: 'Lancashire',
  Ipswich: 'Suffolk',
  'Isle of Anglesey': 'Anglesey',
  Kennet: 'Wiltshire',
  Kerrier: 'Cornwall',
  Kettering: 'Northamptonshire',
  "King's Lynn and West Norfolk": 'Norfolk',
  'Kingston upon Hull, City of': 'Kingston upon Hull',
  Lancaster: 'Lancashire',
  Lewes: 'East Sussex',
  Lichfield: 'Staffordshire',
  Lincoln: 'Lincolnshire',
  'London Airport (Heathrow)': 'Hillingdon',
  Macclesfield: 'Cheshire East',
  Maidstone: 'Kent',
  Maldon: 'Essex',
  'Malvern Hills': 'Worcestershire',
  Mansfield: 'Nottinghamshire',
  Melton: 'Leicestershire',
  Mendip: 'Somerset',
  'Mid Bedfordshire': 'Central Bedfordshire',
  'Mid Devon': 'Devon',
  'Mid Suffolk': 'Suffolk',
  'Mid Sussex': 'West Sussex',
  'Mole Valley': 'Surrey',
  'New Forest': 'Hampshire',
  'Newark and Sherwood': 'Nottinghamshire',
  'Newcastle-under-Lyme': 'Staffordshire',
  'North Ayrshire': 'North Ayshire',
  'North Cornwall': 'Cornwall',
  'North Devon': 'Devon',
  'North Dorset': 'Dorset',
  'North East Derbyshire': 'Derbyshire',
  'North Hertfordshire': 'Hertfordshire',
  'North Kesteven': 'Lincolnshire',
  'North Larkshire': 'North Lanarkshire',
  'North Norfolk': 'Norfolk',
  'North Shropshire': 'Shropshire',
  'North Warwickshire': 'Warwickshire',
  'North West Leicestershire': 'Leicestershire',
  'North Wiltshire': 'Wiltshire',
  Northampton: 'Northamptonshire',
  Norwich: 'Norfolk',
  'Nuneaton and Bedworth': 'Warwickshire',
  'Oadby and Wigston': 'Leicestershire',
  'Orkney Islands': 'Orkney',
  Oswestry: 'Shropshire',
  Oxford: 'Oxfordshire',
  Pendle: 'Lancashire',
  Penwith: 'Cornwall',
  'Perth and Kinross': 'Perthshire and Kinross',
  Preston: 'Lancashire',
  Purbeck: 'Dorset',
  Redditch: 'Worcestershire',
  'Reigate and Banstead': 'Surrey',
  Restormel: 'Cornwall',
  'Ribble Valley': 'Lancashire',
  Richmondshire: 'North Yorkshire',
  Rochford: 'Essex',
  Rossendale: 'Lancashire',
  Rother: 'East Sussex',
  Rugby: 'Warwickshire',
  Runnymede: 'Surrey',
  Rushcliffe: 'Nottinghamshire',
  Rushmoor: 'Hampshire',
  Ryedale: 'North Yorkshire',
  Salisbury: 'Wiltshire',
  Scarborough: 'North Yorkshire',
  Sedgefield: 'Durham',
  Sedgemoor: 'Somerset',
  Selby: 'North Yorkshire',
  Sevenoaks: 'Kent',
  Shepway: 'Kent',
  'Shrewsbury and Atcham': 'Shropshire',
  'South Bedfordshire': 'Central Bedfordshire',
  'South Bucks': 'Buckinghamshire',
  'South Cambridgeshire': 'Cambridgeshire',
  'South Derbyshire': 'Derbyshire',
  'South Hams': 'Devon',
  'South Holland': 'Lincolnshire',
  'South Kesteven': 'Lincolnshire',
  'South Lakeland': 'Cumbria',
  'South Larkshire': 'South Lanarkshire',
  'South Norfolk': 'Norfolk',
  'South Northamptonshire': 'Northamptonshire',
  'South Oxfordshire': 'Oxfordshire',
  'South Ribble': 'Lancashire',
  'South Shropshire': 'Shropshire',
  'South Somerset': 'Somerset',
  'South Staffordshire': 'Staffordshire',
  Spelthorne: 'Surrey',
  'St. Albans': 'Hertfordshire',
  'St. Edmundsbury': 'Suffolk',
  'St. Helens': 'Merseyside',
  Stafford: 'Staffordshire',
  'Staffordshire Moorlands': 'Staffordshire',
  Stevege: 'Hertfordshire',
  Stevenage: 'Hertfordshire',
  'Stratford-upon-Avon': 'Warwickshire',
  Stroud: 'Gloucestershire',
  'Suffolk Coastal': 'Suffolk',
  'Surrey Heath': 'Surrey',
  Swale: 'Kent',
  Tamworth: 'Staffordshire',
  Tandridge: 'Surrey',
  'Taunton Deane': 'Somerset',
  Teesdale: 'Durham',
  Teignbridge: 'Devon',
  Tendring: 'Essex',
  'Test Valley': 'Hampshire',
  Tewkesbury: 'Gloucestershire',
  Thanet: 'Kent',
  'The Vale of Glamorgan': 'Vale of Glamorgan',
  'Three Rivers': 'Hertfordshire',
  'Tonbridge and Malling': 'Kent',
  Torridge: 'Devon',
  'Tunbridge Wells': 'Kent',
  Tynedale: 'Northumberland',
  Uttlesford: 'Essex',
  'Vale Royal': 'Cheshire West and Chester',
  'Vale of White Horse': 'Oxfordshire',
  Wansbeck: 'Northumberland',
  Warwick: 'Warwickshire',
  Watford: 'Hertfordshire',
  Waveney: 'Suffolk',
  Waverley: 'Surrey',
  Wealden: 'East Sussex',
  'Wear Valley': 'Durham',
  Wellingborough: 'Northamptonshire',
  'Welwyn Hatfield': 'Hertfordshire',
  'West Devon': 'Devon',
  'West Dorset': 'Dorset',
  'West Lancashire': 'Lancashire',
  'West Lindsey': 'Lincolnshire',
  'West Oxfordshire': 'Oxfordshire',
  'West Somerset': 'Somerset',
  'West Wiltshire': 'Wiltshire',
  'Western Isles': 'Eilean Siar',
  'Weymouth and Portland': 'Dorset',
  Winchester: 'Hampshire',
  'Windsor and Maidenhead': 'Royal Borough of Windsor and Maidenhead',
  Wirral: 'Merseyside',
  Woking: 'Surrey',
  Worcester: 'Worcestershire',
  Worthing: 'West Sussex',
  Wychavon: 'Worcestershire',
  Wycombe: 'Buckinghamshire',
  Wyre: 'Lancashire',
  'Wyre Forest': 'Worcestershire'
};

const LOOKUPS: Record<string, Record<string, string>> = {
  united_kingdom_states: Object.fromEntries(Object.entries(UK_DISTRICT_TO_REGION).map(([k, v]) => [normRegionName(k), v]))
};

export interface RegionResolution {
  pack: MapPack;
  /** value in the data -> exact region name in the pack (only values that need renaming are listed) */
  renames: Record<string, string>;
  /** share (0-1) of the weight whose value resolves to a region */
  coverage: number;
}

/**
 * Picks the map pack that covers the most weight of `values` (exact names + curated lookups) and returns the renames
 * needed. Returns undefined when no pack covers at least `minCoverage` of the weight.
 */
export function resolveRegions(values: { value: string; weight: number }[], minCoverage = 0.8): RegionResolution | undefined {
  const total = values.reduce((s, v) => s + Math.max(0, v.weight), 0);
  if (total <= 0) return undefined;
  let best: RegionResolution | undefined;
  for (const pack of loadMapPacksForApi()) {
    const byNorm = new Map(pack.regions.map((r) => [normRegionName(r), r]));
    const lookup = LOOKUPS[pack.id] || {};
    const renames: Record<string, string> = {};
    let covered = 0;
    for (const v of values) {
      const n = normRegionName(v.value);
      const region = byNorm.get(n) ?? lookup[n];
      if (!region) continue;
      covered += Math.max(0, v.weight);
      if (region !== v.value) renames[v.value] = region;
    }
    const coverage = covered / total;
    if (!best || coverage > best.coverage) best = { pack, renames, coverage };
  }
  return best && best.coverage >= minCoverage ? best : undefined;
}
