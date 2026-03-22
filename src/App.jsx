import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Building2,
  CalendarDays,
  Globe2,
  LoaderCircle,
  MapPinned,
  Microscope,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import { CircleMarker, MapContainer, Popup, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const SEARCH_TERMS = [
  'male contraception',
  'male contraceptive',
  'YCT-529',
  'NLS-133',
  'Plan A occlusion',
  'Sildosin male contraceptive',
];

const ONGOING_STATUSES = new Set([
  'NOT_YET_RECRUITING',
  'RECRUITING',
  'ENROLLING_BY_INVITATION',
  'ACTIVE_NOT_RECRUITING',
]);

const STATUS_LABELS = {
  NOT_YET_RECRUITING: 'Not yet recruiting',
  RECRUITING: 'Recruiting',
  ENROLLING_BY_INVITATION: 'Enrolling by invitation',
  ACTIVE_NOT_RECRUITING: 'Active, not recruiting',
};

const STATUS_STYLES = {
  NOT_YET_RECRUITING: 'border-amber-200 bg-amber-50 text-amber-800',
  RECRUITING: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  ENROLLING_BY_INVITATION: 'border-sky-200 bg-sky-50 text-sky-800',
  ACTIVE_NOT_RECRUITING: 'border-slate-200 bg-slate-100 text-slate-700',
};

const RELEVANCE_PATTERNS = [
  /\bmale contracept/i,
  /\bmale contraception/i,
  /\bnon[- ]hormonal male/i,
  /\bvas occlusion/i,
  /\byct[- ]529\b/i,
  /\bnls[- ]133\b/i,
  /\bplan a\b/i,
  /\bsildosin\b/i,
];

const STATUS_ORDER = {
  RECRUITING: 0,
  ENROLLING_BY_INVITATION: 1,
  NOT_YET_RECRUITING: 2,
  ACTIVE_NOT_RECRUITING: 3,
};

const MAP_BOUNDS_PADDING = [40, 40];
const DEFAULT_MAP_CENTER = [20, 0];
const DEFAULT_MAP_ZOOM = 2;

function formatDate(value) {
  if (!value) return 'Unspecified';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: value.length > 7 ? 'numeric' : undefined,
  });
}

function formatStatus(value) {
  return STATUS_LABELS[value] || value || 'Unknown';
}

function studyUrl(nctId) {
  return `https://clinicaltrials.gov/study/${nctId}`;
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`ClinicalTrials.gov returned ${response.status}`);
  }
  return response.json();
}

async function fetchStudiesForTerm(term, maxPages = 3) {
  const studies = [];
  let nextPageToken = '';
  let pageCount = 0;

  do {
    const params = new URLSearchParams({
      'query.term': term,
      'filter.overallStatus': Array.from(ONGOING_STATUSES).join(','),
      pageSize: '20',
    });

    if (nextPageToken) {
      params.set('pageToken', nextPageToken);
    }

    const url = `https://clinicaltrials.gov/api/v2/studies?${params.toString()}`;
    const data = await fetchJson(url);
    studies.push(...(data.studies || []));
    nextPageToken = data.nextPageToken || '';
    pageCount += 1;
  } while (nextPageToken && pageCount < maxPages);

  return studies;
}

function normalizeStudy(rawStudy) {
  const protocol = rawStudy.protocolSection || {};
  const identification = protocol.identificationModule || {};
  const status = protocol.statusModule || {};
  const sponsor = protocol.sponsorCollaboratorsModule || {};
  const design = protocol.designModule || {};
  const description = protocol.descriptionModule || {};
  const conditions = protocol.conditionsModule || {};
  const locationsModule = protocol.contactsLocationsModule || {};
  const eligibility = protocol.eligibilityModule || {};
  const interventions = protocol.armsInterventionsModule || {};

  const locations = (locationsModule.locations || [])
    .filter((location) => location?.geoPoint?.lat !== undefined && location?.geoPoint?.lon !== undefined)
    .map((location, index) => ({
      id: `${identification.nctId || 'unknown'}-${index}`,
      facility: location.facility || 'Study location',
      city: location.city || '',
      state: location.state || '',
      country: location.country || '',
      status: location.status || status.overallStatus || '',
      lat: Number(location.geoPoint.lat),
      lon: Number(location.geoPoint.lon),
    }))
    .filter((location) => Number.isFinite(location.lat) && Number.isFinite(location.lon));

  const phases = Array.isArray(design.phases)
    ? design.phases.filter((phase) => phase && phase !== 'NA').map((phase) => phase.replace('PHASE', 'Phase '))
    : [];

  const textBlob = [
    identification.briefTitle,
    identification.officialTitle,
    ...(conditions.conditions || []),
    ...(conditions.keywords || []),
    ...(interventions.interventions || []).map((entry) => entry.name),
    sponsor.leadSponsor?.name,
  ]
    .filter(Boolean)
    .join(' | ');

  return {
    nctId: identification.nctId || '',
    title: identification.briefTitle || identification.officialTitle || 'Untitled study',
    officialTitle: identification.officialTitle || '',
    sponsor: sponsor.leadSponsor?.name || identification.organization?.fullName || 'Unknown sponsor',
    status: status.overallStatus || 'UNKNOWN',
    phase: phases.join(', ') || design.studyType || 'Unspecified',
    summary: description.briefSummary || description.detailedDescription || 'No summary available.',
    conditions: conditions.conditions || [],
    keywords: conditions.keywords || [],
    sex: eligibility.sex || 'ALL',
    startDate: status.startDateStruct?.date || '',
    lastUpdated: status.lastUpdatePostDateStruct?.date || status.lastUpdateSubmitDate || '',
    url: studyUrl(identification.nctId),
    locations,
    textBlob,
  };
}

function isRelevantStudy(study) {
  if (!ONGOING_STATUSES.has(study.status)) {
    return false;
  }

  return RELEVANCE_PATTERNS.some((pattern) => pattern.test(study.textBlob));
}

function dedupeStudies(studies) {
  const seen = new Map();

  for (const study of studies) {
    if (!study.nctId) continue;

    const existing = seen.get(study.nctId);
    if (!existing) {
      seen.set(study.nctId, study);
      continue;
    }

    if (study.locations.length > existing.locations.length) {
      seen.set(study.nctId, study);
    }
  }

  return Array.from(seen.values());
}

function sortStudies(studies) {
  return [...studies].sort((left, right) => {
    const statusDiff = (STATUS_ORDER[left.status] ?? 99) - (STATUS_ORDER[right.status] ?? 99);
    if (statusDiff !== 0) return statusDiff;

    const updatedDiff = new Date(right.lastUpdated || 0) - new Date(left.lastUpdated || 0);
    if (updatedDiff !== 0) return updatedDiff;

    return left.title.localeCompare(right.title);
  });
}

function MapViewport({ locations }) {
  const map = useMap();

  useEffect(() => {
    if (!locations.length) {
      map.setView(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
      return;
    }

    const bounds = L.latLngBounds(locations.map((location) => [location.lat, location.lon]));
    map.fitBounds(bounds, { padding: MAP_BOUNDS_PADDING, maxZoom: 8 });
  }, [locations, map]);

  return null;
}

function Badge({ children, className = '' }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${className}`}>
      {children}
    </span>
  );
}

function StatCard({ icon: Icon, label, value, hint }) {
  return (
    <div className="rounded-[28px] border border-white/60 bg-white/80 p-5 shadow-[0_18px_60px_-30px_rgba(15,23,42,0.45)] backdrop-blur">
      <div className="mb-3 flex items-center gap-2 text-slate-500">
        <Icon className="h-4 w-4" />
        <span className="text-xs font-semibold uppercase tracking-[0.2em]">{label}</span>
      </div>
      <div className="text-3xl font-semibold text-slate-950">{value}</div>
      <p className="mt-2 text-sm text-slate-500">{hint}</p>
    </div>
  );
}

function EmptyState({ title, body }) {
  return (
    <div className="rounded-[28px] border border-dashed border-slate-300 bg-white/70 p-8 text-center">
      <div className="text-lg font-semibold text-slate-900">{title}</div>
      <p className="mt-2 text-sm leading-6 text-slate-500">{body}</p>
    </div>
  );
}

function TrialCard({ study, selected, onSelect }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(study.nctId)}
      className={`w-full rounded-[28px] border p-5 text-left transition ${
        selected
          ? 'border-slate-900 bg-slate-900 text-white shadow-[0_24px_70px_-30px_rgba(15,23,42,0.75)]'
          : 'border-white/60 bg-white/85 text-slate-900 shadow-[0_18px_60px_-30px_rgba(15,23,42,0.45)] hover:-translate-y-0.5 hover:border-slate-300'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge className={selected ? 'border-white/20 bg-white/10 text-white' : STATUS_STYLES[study.status] || 'border-slate-200 bg-slate-100 text-slate-700'}>
          {formatStatus(study.status)}
        </Badge>
        <Badge className={selected ? 'border-white/20 bg-white/10 text-white' : 'border-slate-200 bg-slate-100 text-slate-700'}>
          {study.phase}
        </Badge>
      </div>

      <h3 className="mt-4 text-xl font-semibold leading-tight">{study.title}</h3>
      <p className={`mt-3 line-clamp-3 text-sm leading-6 ${selected ? 'text-slate-200' : 'text-slate-600'}`}>
        {study.summary}
      </p>

      <div className={`mt-5 grid gap-3 text-sm sm:grid-cols-2 ${selected ? 'text-slate-200' : 'text-slate-600'}`}>
        <div className="flex items-start gap-2">
          <Building2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{study.sponsor}</span>
        </div>
        <div className="flex items-start gap-2">
          <MapPinned className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{study.locations.length} mapped site{study.locations.length === 1 ? '' : 's'}</span>
        </div>
        <div className="flex items-start gap-2">
          <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Started {formatDate(study.startDate)}</span>
        </div>
        <div className="flex items-start gap-2">
          <RefreshCw className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Updated {formatDate(study.lastUpdated)}</span>
        </div>
      </div>
    </button>
  );
}

export default function App() {
  const [studies, setStudies] = useState([]);
  const [apiInfo, setApiInfo] = useState(null);
  const [selectedStudyId, setSelectedStudyId] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError('');

      try {
        const [version, ...results] = await Promise.all([
          fetchJson('https://clinicaltrials.gov/api/v2/version'),
          ...SEARCH_TERMS.map((term) => fetchStudiesForTerm(term)),
        ]);

        if (cancelled) return;

        const normalized = results
          .flat()
          .map(normalizeStudy)
          .filter(isRelevantStudy);

        const deduped = sortStudies(dedupeStudies(normalized));
        setStudies(deduped);
        setApiInfo(version);
        setSelectedStudyId((current) => current || deduped[0]?.nctId || '');
      } catch (loadError) {
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : 'Failed to load studies.');
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, []);

  const filteredStudies = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();

    return studies.filter((study) => {
      const matchesQuery =
        !normalizedQuery ||
        [
          study.title,
          study.sponsor,
          study.nctId,
          study.phase,
          ...study.conditions,
          ...study.keywords,
          ...study.locations.map((location) => `${location.facility} ${location.city} ${location.state} ${location.country}`),
        ]
          .join(' | ')
          .toLowerCase()
          .includes(normalizedQuery);

      const matchesStatus = statusFilter === 'ALL' || study.status === statusFilter;
      return matchesQuery && matchesStatus;
    });
  }, [query, statusFilter, studies]);

  const selectedStudy = useMemo(() => {
    return filteredStudies.find((study) => study.nctId === selectedStudyId) || filteredStudies[0] || null;
  }, [filteredStudies, selectedStudyId]);

  const visibleLocations = useMemo(() => {
    return filteredStudies.flatMap((study) =>
      study.locations.map((location) => ({
        ...location,
        studyId: study.nctId,
        studyTitle: study.title,
        studyStatus: study.status,
      })),
    );
  }, [filteredStudies]);

  const stats = useMemo(() => {
    const countries = new Set(visibleLocations.map((location) => location.country).filter(Boolean));
    const recruiting = filteredStudies.filter((study) => study.status === 'RECRUITING').length;
    const sponsors = new Set(filteredStudies.map((study) => study.sponsor).filter(Boolean));

    return {
      trialCount: filteredStudies.length,
      recruitingCount: recruiting,
      locationCount: visibleLocations.length,
      countryCount: countries.size,
      sponsorCount: sponsors.size,
    };
  }, [filteredStudies, visibleLocations]);

  useEffect(() => {
    if (!selectedStudy && selectedStudyId) {
      setSelectedStudyId(filteredStudies[0]?.nctId || '');
    }
  }, [filteredStudies, selectedStudy, selectedStudyId]);

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top_left,_rgba(14,165,233,0.14),_transparent_30%),radial-gradient(circle_at_top_right,_rgba(249,115,22,0.14),_transparent_25%),linear-gradient(180deg,_#f8fafc_0%,_#e2e8f0_100%)] text-slate-900">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <section className="overflow-hidden rounded-[36px] border border-slate-200/70 bg-[linear-gradient(135deg,_rgba(15,23,42,0.97),_rgba(17,94,89,0.94))] p-8 text-white shadow-[0_30px_120px_-45px_rgba(15,23,42,0.95)]">
          <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-3xl">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/10 px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-teal-100">
                <Microscope className="h-3.5 w-3.5" />
                MCI Clinical Trials
              </div>
              <h1 className="mt-5 max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">
                Ongoing male contraceptive trials, sourced live from ClinicalTrials.gov
              </h1>
              <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-200 sm:text-base">
                This page pulls active male-contraception records from the ClinicalTrials.gov v2 API, filters out unrelated reproductive-health studies,
                and shows both the current trial list and every mapped recruitment site.
              </p>
            </div>

            <div className="rounded-[28px] border border-white/10 bg-white/10 p-5 text-sm text-slate-200 backdrop-blur">
              <div className="font-semibold text-white">Source</div>
              <div className="mt-2">ClinicalTrials.gov API {apiInfo?.apiVersion || '...'}</div>
              <div className="mt-1">Data timestamp: {apiInfo?.dataTimestamp ? formatDate(apiInfo.dataTimestamp) : 'Loading...'}</div>
              <div className="mt-4">
                <a
                  href="https://clinicaltrials.gov/api/gui/ref/api_urls"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 font-medium text-teal-100 transition hover:text-white"
                >
                  API reference <ArrowUpRight className="h-4 w-4" />
                </a>
              </div>
            </div>
          </div>
        </section>

        <section className="mt-8 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
          <StatCard icon={Microscope} label="Trials" value={stats.trialCount} hint="Current ongoing studies after filtering." />
          <StatCard icon={Users} label="Recruiting" value={stats.recruitingCount} hint="Studies actively recruiting participants." />
          <StatCard icon={MapPinned} label="Mapped Sites" value={stats.locationCount} hint="Locations with coordinates from the API." />
          <StatCard icon={Globe2} label="Countries" value={stats.countryCount} hint="Distinct countries represented on the map." />
          <StatCard icon={Building2} label="Sponsors" value={stats.sponsorCount} hint="Unique lead sponsors in view." />
        </section>

        <section className="mt-8 rounded-[32px] border border-white/60 bg-white/80 p-5 shadow-[0_18px_60px_-30px_rgba(15,23,42,0.45)] backdrop-blur">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr),220px]">
            <label className="block">
              <div className="mb-2 text-sm font-semibold text-slate-700">Search trials, sponsors, locations, or NCT IDs</div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="YCT-529, Australia, recruiting, Next Life Sciences..."
                  className="w-full rounded-2xl border border-slate-300 bg-white px-10 py-3 text-sm outline-none transition focus:border-teal-500"
                />
              </div>
            </label>

            <label className="block">
              <div className="mb-2 text-sm font-semibold text-slate-700">Status</div>
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-teal-500"
              >
                <option value="ALL">All ongoing statuses</option>
                {Array.from(ONGOING_STATUSES).map((status) => (
                  <option key={status} value={status}>
                    {formatStatus(status)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        {loading ? (
          <section className="mt-8">
            <EmptyState
              title="Loading live trial data"
              body={
                <span className="inline-flex items-center gap-2">
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                  Fetching ClinicalTrials.gov records and trial locations.
                </span>
              }
            />
          </section>
        ) : null}

        {!loading && error ? (
          <section className="mt-8 rounded-[32px] border border-rose-200 bg-rose-50 p-6 text-rose-900">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <h2 className="text-lg font-semibold">Unable to load ClinicalTrials.gov data</h2>
                <p className="mt-2 text-sm leading-6">{error}</p>
              </div>
            </div>
          </section>
        ) : null}

        {!loading && !error && !filteredStudies.length ? (
          <section className="mt-8">
            <EmptyState title="No trials match the current filters" body="Clear the search or status filter to bring the trial list and map back into view." />
          </section>
        ) : null}

        {!loading && !error && filteredStudies.length ? (
          <section className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1.05fr),minmax(0,0.95fr)]">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-2xl font-semibold text-slate-950">Trial list</h2>
                  <p className="mt-1 text-sm text-slate-500">Click a study to emphasize its locations on the map.</p>
                </div>
                <div className="text-sm text-slate-500">{filteredStudies.length} {filteredStudies.length === 1 ? 'study' : 'studies'}</div>
              </div>

              {filteredStudies.map((study) => (
                <TrialCard
                  key={study.nctId}
                  study={study}
                  selected={study.nctId === selectedStudy?.nctId}
                  onSelect={setSelectedStudyId}
                />
              ))}
            </div>

            <div className="space-y-4 xl:sticky xl:top-6 xl:self-start">
              <div className="rounded-[32px] border border-white/60 bg-white/85 p-5 shadow-[0_18px_60px_-30px_rgba(15,23,42,0.45)]">
                <h2 className="text-2xl font-semibold text-slate-950">Location map</h2>
                <p className="mt-1 text-sm text-slate-500">Every mapped site returned by ClinicalTrials.gov for the studies in view.</p>

                <div className="mt-4 overflow-hidden rounded-[24px] border border-slate-200">
                  <MapContainer
                    center={DEFAULT_MAP_CENTER}
                    zoom={DEFAULT_MAP_ZOOM}
                    scrollWheelZoom={false}
                    className="h-[420px] w-full"
                  >
                    <TileLayer
                      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    />
                    <MapViewport locations={selectedStudy?.locations.length ? selectedStudy.locations : visibleLocations} />
                    {visibleLocations.map((location) => {
                      const selected = location.studyId === selectedStudy?.nctId;

                      return (
                        <CircleMarker
                          key={location.id}
                          center={[location.lat, location.lon]}
                          radius={selected ? 8 : 6}
                          pathOptions={{
                            color: selected ? '#0f172a' : '#0f766e',
                            fillColor: selected ? '#0f172a' : '#14b8a6',
                            fillOpacity: selected ? 0.9 : 0.75,
                            weight: selected ? 2 : 1,
                          }}
                        >
                          <Popup>
                            <div className="max-w-xs">
                              <div className="font-semibold text-slate-900">{location.facility}</div>
                              <div className="mt-1 text-sm text-slate-600">
                                {[location.city, location.state, location.country].filter(Boolean).join(', ')}
                              </div>
                              <div className="mt-3 text-sm font-medium text-slate-900">{location.studyTitle}</div>
                              <div className="mt-1 text-xs text-slate-500">{formatStatus(location.studyStatus)}</div>
                            </div>
                          </Popup>
                        </CircleMarker>
                      );
                    })}
                  </MapContainer>
                </div>
              </div>

              {selectedStudy ? (
                <div className="rounded-[32px] border border-white/60 bg-white/85 p-5 shadow-[0_18px_60px_-30px_rgba(15,23,42,0.45)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className={STATUS_STYLES[selectedStudy.status] || 'border-slate-200 bg-slate-100 text-slate-700'}>
                      {formatStatus(selectedStudy.status)}
                    </Badge>
                    <Badge className="border-slate-200 bg-slate-100 text-slate-700">{selectedStudy.nctId}</Badge>
                  </div>

                  <h3 className="mt-4 text-2xl font-semibold text-slate-950">{selectedStudy.title}</h3>
                  <p className="mt-3 text-sm leading-7 text-slate-600">{selectedStudy.summary}</p>

                  <div className="mt-5 grid gap-3 text-sm text-slate-600 sm:grid-cols-2">
                    <div>
                      <div className="font-semibold text-slate-900">Sponsor</div>
                      <div className="mt-1">{selectedStudy.sponsor}</div>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900">Phase / type</div>
                      <div className="mt-1">{selectedStudy.phase}</div>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900">Start date</div>
                      <div className="mt-1">{formatDate(selectedStudy.startDate)}</div>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900">Last updated</div>
                      <div className="mt-1">{formatDate(selectedStudy.lastUpdated)}</div>
                    </div>
                  </div>

                  <div className="mt-5">
                    <div className="font-semibold text-slate-900">Mapped locations</div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {selectedStudy.locations.length ? (
                        selectedStudy.locations.map((location) => (
                          <Badge key={location.id} className="border-slate-200 bg-slate-100 text-slate-700">
                            {[location.city, location.state, location.country].filter(Boolean).join(', ') || location.facility}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-sm text-slate-500">No coordinates were supplied for this study.</span>
                      )}
                    </div>
                  </div>

                  <div className="mt-6">
                    <a
                      href={selectedStudy.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 rounded-2xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-700"
                    >
                      View on ClinicalTrials.gov <ArrowUpRight className="h-4 w-4" />
                    </a>
                  </div>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
