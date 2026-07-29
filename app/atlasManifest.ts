export type TractFeatures = {
  mobility_need: number;
  poverty: number;
  child_reach: number;
  precision: number;
};

export type Tract = {
  id: string;
  county: string;
  countyFips: string;
  tract: string;
  commutingZone: string;
  mobilityRaw: number;
  mobilityShrunk: number;
  mobilitySe: number;
  reliability: number;
  mobilityRankShift: number;
  incarcerationPrediction: number | null;
  children: number;
  poverty: number;
  collegeShare: number | null;
  singleParentShare: number | null;
  shortCommuteShare: number | null;
  medianRent: number | null;
  priority: number;
  priorityRaw: number;
  features: TractFeatures;
  featuresRaw: TractFeatures;
};

export type CandidateFeatures = {
  connection_gap: number;
  poverty: number;
  child_reach: number;
};

export type Candidate = {
  id: string;
  tract2020: string;
  city: string;
  state: string;
  msa: string;
  neighborhood: string | null;
  latitude: number;
  longitude: number;
  coordinateQuality: "plausible" | "review";
  opportunityGap: number;
  upwardMobility: number;
  nearbyAdultIncome: number | null;
  poverty: number;
  medianHouseholdIncome: number | null;
  population: number | null;
  children: number | null;
  features: CandidateFeatures;
  reviewPriority: number;
};

export type AtlasPayload = {
  tracts: Tract[];
};

export type CandidatePayload = {
  candidates: Candidate[];
};

export const ATLAS_MANIFEST = {
  schemaVersion: "2.0.0",
  recordCount: 1_448,
  scope: "Massachusetts, 2010 Census tract definitions",
  sources: [
    {
      sha256:
        "d246a041179cac832983f1814725e91c8f99adc41d31b06ee3ac9b4f662be10b",
    },
    {
      sha256:
        "69c158b7cf6e6cd0ce432de3dca4b0c326ab3b34c4a1a9fe8c76933561a25b54",
    },
  ],
  empiricalBayes: {
    grandMean: 45.8307,
    observedVariance: 42.4417,
    meanSamplingVariance: 10.9684,
    betweenTractVariance: 31.4733,
    signalShare: 0.7416,
  },
  countyCounts: {
    Hampden: 102,
    Worcester: 170,
    Suffolk: 189,
    Essex: 162,
    Plymouth: 99,
    Bristol: 125,
    Berkshire: 39,
    Middlesex: 317,
    Franklin: 18,
    Hampshire: 32,
    Barnstable: 56,
    Norfolk: 130,
    Dukes: 4,
    Nantucket: 5,
  },
} as const;

export const CONNECTION_MANIFEST = {
  schemaVersion: "1.0.0",
  recordCount: 1_333,
  stateCount: 42,
  scope: "OI-selected connection-based revitalization candidates",
  sources: [
    {
      sha256:
        "ee7f2bf8acec30dd966684df03bd042d11cd95e7fc8590e7da4e6e84c53bddad",
    },
    {
      sha256:
        "3796b3d096031005dd9c8641324e3dc94dd43dc9ffb9365c46387b509482be9b",
    },
  ],
} as const;

export const DEFAULT_TRACT: Tract = {
  id: "25013801901",
  county: "Hampden",
  countyFips: "013",
  tract: "801901",
  commutingZone: "Springfield",
  mobilityRaw: 33.31,
  mobilityShrunk: 33.75,
  mobilitySe: 1.07,
  reliability: 0.9649,
  mobilityRankShift: 9,
  incarcerationPrediction: 4.28,
  children: 1_111,
  poverty: 44.76,
  collegeShare: 17.79,
  singleParentShare: 71.53,
  shortCommuteShare: 22.45,
  medianRent: null,
  priority: 98.7,
  priorityRaw: 98.5,
  features: {
    mobility_need: 0.9952,
    poverty: 0.982,
    child_reach: 0.9703,
    precision: 0.9976,
  },
  featuresRaw: {
    mobility_need: 0.9889,
    poverty: 0.982,
    child_reach: 0.9703,
    precision: 0.9976,
  },
};

export const DEFAULT_CANDIDATE: Candidate = {
  id: "36087011506",
  tract2020: "36087011506",
  city: "Spring Valley",
  state: "NY",
  msa: "New York-Newark-Jersey City, NY-NJ-PA",
  neighborhood: "Spring Valley",
  latitude: 41.144306,
  longitude: -74.028282,
  coordinateQuality: "plausible",
  opportunityGap: 21.4,
  upwardMobility: 35.4,
  nearbyAdultIncome: 56.9,
  poverty: 60,
  medianHouseholdIncome: 29_325,
  population: 6_503,
  children: 3_689,
  features: {
    connection_gap: 0.9756,
    poverty: 0.9955,
    child_reach: 0.9962,
  },
  reviewPriority: 98.5,
};
