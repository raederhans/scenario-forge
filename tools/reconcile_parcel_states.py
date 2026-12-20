"""Reassign reviewed economic states while conserving each source country's totals.

The input is the published strategic layer after island recovery and subdivision.
Only previously unanchored states need a metric snapshot. A reused bucket already
contains its own measurements. Political sovereignty is never derived from a
source economy's tag (for example, a colony may have its own editor tag).
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from copy import deepcopy
import json
import math
from pathlib import Path
import sys

from shapely import Point

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.json_source import read_json_source
from scenario_builder.hoi4.strategic import STRATEGIC_METRIC_KEYS, _add_metrics, _metric_summary
from scenario_builder.hoi4.reviewed_locations import PARCEL_SITES, apply_parcel_sites, refresh_anchor_metadata
from tools.parcel_island_history import (
    SnapshotState, metric_values, repair_resource_points, transfer_state_buckets, unmodeled_bucket,
)
from tools.refine_political_boundaries import changed_faces
from tools.repair_scenario_capitals import write_if_changed

RULE = ROOT / 'data/scenario-rules/parcel_state_attribution.json'
SCOPES = ('hoi4_1936', 'hoi4_1939', 'tno_1962')


def balances(strategic):
    totals = defaultdict(dict)
    for bucket in strategic['buckets'].values():
        _add_metrics(totals[bucket['owner_tag']], metric_values(bucket))
    values = {(owner, key): value for owner, row in totals.items() for key, value in row.items()}
    for point in strategic['resource_points']['features']:
        row = point['properties']
        key = (row['owner_tag'], 'marker_' + row['resource'])
        values[key] = values.get(key, 0.0) + float(row['amount'])
    return values


def reviewed_anchors(directory, candidates):
    """Put a promoted state's resource symbols inside its largest reviewed face."""
    ids = {fid for members in candidates.values() for fid in members}
    shapes = changed_faces(read_json_source(directory / 'runtime_topology.topo.json'), ids)
    result = {}
    for sid, members in candidates.items():
        pieces = []
        for fid in sorted(members):
            shape = shapes[fid]
            pieces.extend(shape.geoms if shape.geom_type == 'MultiPolygon' else [shape])
        face = max(pieces, key=lambda poly: poly.area)
        point = face.representative_point()
        if point.is_empty or not face.contains(point):
            raise ValueError(f'State {sid} has no representative land point')
        result[sid] = (point.x, point.y)
    return result


def rebind_victory_points(points, owners, lineage, cities, shapes):
    """Update retired land IDs. Preserve source coordinates, values and state IDs."""
    updates = []
    for row in points:
        previous = row.get('host_feature_id')
        if not previous or previous in owners:
            continue
        children = lineage.get(previous, ())
        if not children or any(fid not in owners or fid not in shapes for fid in children):
            raise ValueError(f'No complete political successors for victory point on {previous}')
        host = cities.get(row.get('city_id'))
        hits = []
        if row.get('lon') is not None and row.get('lat') is not None:
            point = Point(row['lon'], row['lat'])
            hits = [fid for fid in children if shapes[fid].covers(point)]
        if host in children and (not hits or host in hits):
            # A source point in a lake or estuary may fall outside all land.
            # Its reviewed city still identifies a single descendant.
            target = host
        elif len(hits) == 1:
            target = hits[0]
        else:
            raise ValueError(f"Ambiguous victory point on {previous}: {row.get('name')}")
        updates.append((row, target))
    for row, target in updates:
        row['host_feature_id'] = target
    return len(updates)


def refresh_victory_hosts(directory, owners, data):
    pending = {row['host_feature_id'] for row in data.get('victory_points', ())
               if row.get('host_feature_id') and row['host_feature_id'] not in owners}
    if not pending:
        return 0
    overrides = read_json_source(directory / 'manifest.json')['hierarchy_overrides']
    successors = {**overrides.get('feature_splits', {}),
                  **{k: [v] for k, v in overrides.get('feature_redirects', {}).items()}}
    world = read_json_source(directory.parent.parent / 'world_cities.geojson')
    cities = {p['city_id']: p.get('host_feature_id') for f in world['features'] for p in [f['properties']]}
    edits = read_json_source(directory / 'city_overrides.json')['cities']
    cities.update({key: row['host_feature_id'] for key, row in edits.items() if 'host_feature_id' in row})
    ids = {fid for key in pending for fid in successors.get(key, ())}
    shapes = changed_faces(read_json_source(directory / 'runtime_topology.topo.json'), ids)
    return rebind_victory_points(data['victory_points'], owners, successors, cities, shapes)


def reconcile(original, owners, rules, find_anchors, *, splits=None, pending_splits=None):
    """Validate the full change set before returning any writable payload."""
    scope = original['scenario_id']
    config = rules['scenarios'][scope]
    review = rules['reviews'][config['review']]
    local = config.get('additional_reviews', {})
    if review.keys() & local.keys():
        raise ValueError(f'Duplicate state attribution for {scope}')
    review = {**review, **local}
    # The two HOI4 bookmarks share geographic decisions but some colonies
    # changed opening owner or source pool between the two snapshots.
    expected = config.get('opening_exceptions', {})
    if expected.keys() - review.keys():
        raise ValueError(f'Opening exceptions without a geographic decision in {scope}')
    # The TNO builder publishes an ISO day. Its source bookmark also has an hour.
    day = '-'.join(part.zfill(2) for part in config['as_of'].split('.')[:3])
    if original['as_of_date'] not in (config['as_of'], day):
        raise ValueError(f'Unexpected economic snapshot date in {scope}')
    data = deepcopy(original)
    links, buckets = data['bucket_by_feature'], data['buckets']
    if set(links) != set(owners) or set(links.values()) - set(buckets):
        raise ValueError(f'Incomplete source state coverage for {scope}')
    states = {int(key): SnapshotState(int(key), row['file_name'], row['owner_tag'],
                                      '', [], row.get('metrics', {}))
              for key, row in config['states'].items()}
    members = defaultdict(list)
    updates = {}
    pending = {child: parent for parent, children in (pending_splits or {}).items()
               if parent in owners for child in children}
    for key, entry in review.items():
        sid = entry['state']
        new = f's{sid}'
        opening = expected.get(key, entry)
        if key in pending:
            if key in owners or owners[pending[key]] != opening['owner']:
                raise ValueError(f'Inconsistent pending subdivision {scope}/{key}')
            # The first pass fixes the parent. Its children are checked and
            # disaggregated immediately after the topology has been split.
            continue
        # A zone can have been subdivided after its source state was fixed.
        # Check all surviving leaves. A more specific reviewed child has
        # precedence over the whole-zone attribution.
        leaves = [key] if key in owners else (splits or {}).get(key)
        if not leaves or len(set(leaves)) != len(leaves):
            raise ValueError(f'Stale attribution for {scope}/{key}')
        if sid not in states or (new not in buckets and
                                 set(states[sid].metrics) != set(STRATEGIC_METRIC_KEYS)):
            raise ValueError(f'Missing snapshot for {scope}/{sid}')
        for fid in leaves:
            if fid != key and fid in review:
                continue
            if owners.get(fid) != opening['owner'] or links.get(fid) not in (opening['previous'], new):
                raise ValueError(f'Stale attribution for {scope}/{fid}')
            members[sid].append(fid)
            if links[fid] != new:
                updates[fid] = new
    for fid, entry in config.get('unmodeled_islands', {}).items():
        owner = entry['owner']
        if fid in review or owners.get(fid) != owner:
            raise ValueError(f'Unexpected unmodeled island {scope}/{fid}')
        target = unmodeled_bucket(buckets, owner)
        if (links[fid] not in (entry['previous'], target)
                or buckets[target].get('owner_tag') != owner
                or any(metric_values(buckets[target]).values())):
            raise ValueError(f'Unexpected unmodeled island economy {scope}/{fid}')
        if links[fid] != target:
            updates[fid] = target
    links.update(updates)
    abandoned = set(original['bucket_by_feature'].values()) - set(links.values())
    promoted = transfer_state_buckets(buckets, states, members.keys(), pool_snapshot=config['pools'],
                                      attribution='reviewed_parcel_state')
    # A country's final pooled parcels can all receive dedicated states in
    # this step. Check the residual balance after the transfer, never before.
    for key in sorted(abandoned):
        if any(metric_values(buckets[key]).values()):
            raise ValueError(f'No remaining parcel for nonempty state {key} in {scope}')
    if promoted:
        anchors = find_anchors({sid: members[sid] for sid in sorted(promoted)})
        if set(anchors) != promoted:
            raise ValueError('Incomplete resource anchor set')
        repair_resource_points(data['resource_points'], states, promoted, anchors,
                               anchor_kind='reviewed_parcel')
        diag = data['diagnostics']
        diag['states_anchored'] += len(promoted)
        diag['states_pooled'] -= len(promoted)
        if diag['states_pooled'] < 0:
            raise ValueError('Promoted more states than recorded in country pools')
        diag['resource_point_count'] = len(data['resource_points']['features'])
        if 'located_pooled_states' in diag:
            diag['located_pooled_states'] = sorted(set(diag['located_pooled_states']) - promoted)
    if len(buckets) != len(original['buckets']):
        data['metrics'] = _metric_summary(buckets)
    before, after = balances(original), balances(data)
    changed = {key: (before.get(key, 0), after.get(key, 0)) for key in before.keys() | after.keys()
               if not math.isclose(before.get(key, 0), after.get(key, 0), rel_tol=0, abs_tol=1e-8)}
    if changed:
        raise ValueError(f'Economic total changed in {scope}: {changed}')
    return data, dict(scenario=scope, links_changed=len(updates), promoted=sorted(promoted),
                      cleared_zero_buckets=sorted(abandoned))


def align_reviewed_cities(scope, cities, world, points, owners, reviews):
    """Use the same parcel for a reviewed city and its strategic marker."""
    indexed = {(p['state_id'], p['province_id']): p for p in points}
    edits = cities['cities']
    changed = 0
    for rule in reviews:
        cid = rule.get('city_id')
        if not cid or scope not in rule['maps'] or rule.get('after_split') in owners:
            continue
        point = indexed[rule['state_id'], rule['province_id']]
        if point.get('city_id') != cid:
            raise ValueError(f'Unexpected city at {scope}/{rule["name"]}')
        if cid not in world and cid not in edits:
            # An island capital can be introduced in the final capital pass.
            # Its hint and override will both come from that reviewed site.
            from map_builder.scenario_capital_rules import ADDITIONAL_CAPITAL_CITIES
            if cid in ADDITIONAL_CAPITAL_CITIES:
                continue
            raise ValueError(f'Unregistered city at {scope}/{cid}')
        host = rule['host']
        previous = edits.get(cid, {}).get('host_feature_id', world.get(cid))
        if previous == host:
            continue
        if previous not in (None, '', rule['previous'], rule.get('after_split')):
            raise ValueError(f'Unreviewed city relocation {scope}/{cid} from {previous} to {host}')
        entry = edits.setdefault(cid, {'city_id': cid, 'stable_key': 'id::' + cid})
        entry['host_feature_id'] = host
        # A restored coastal parcel may contain the original source point.
        # Undo only an explicit coastal adjustment at this very point.
        for hint in cities.get('capital_city_hints', {}).values():
            if (hint.get('city_id') == cid and hint.get('host_feature_id') == previous
                    and hint.get('coordinate_adjustment') == 'simplified_coastline'
                    and hint.get('source_coordinates') == [point['lon'], point['lat']]
                    and not rule.get('coastal_gap_km')):
                hint.update(host_feature_id=host, lon=point['lon'], lat=point['lat'])
                hint.pop('coordinate_adjustment')
                hint.pop('source_coordinates')
                entry.pop('lon', None)
                entry.pop('lat', None)
        changed += 1
    return changed


def publish_states(directory, *, write, rules=None, pending_splits=None):
    rules = rules if rules is not None else read_json_source(RULE)
    path = directory / 'strategic_values.by_feature.json'
    source = read_json_source(path)
    if source['scenario_id'] != directory.name:
        raise ValueError(f'Wrong scenario in {path}')
    owners = read_json_source(directory / 'owners.by_feature.json')['owners']
    lineage = read_json_source(directory / 'manifest.json').get('hierarchy_overrides', {})
    data, report = reconcile(source, owners, rules, lambda rows: reviewed_anchors(directory, rows),
                             splits=lineage.get('feature_splits'), pending_splits=pending_splits)
    reviews = read_json_source(PARCEL_SITES)['entries']
    changed = apply_parcel_sites(data["victory_points"], directory.name, owners, rules=reviews,
                                 links=data["bucket_by_feature"])
    report['victory_points_rebound'] = changed + refresh_victory_hosts(directory, owners, data)
    if changed:
        refresh_anchor_metadata(data)
    city_path = directory / 'city_overrides.json'
    cities = read_json_source(city_path)
    world = {f['properties']['city_id']: f['properties'].get('host_feature_id')
             for f in read_json_source(directory.parent.parent / 'world_cities.geojson')['features']}
    report['cities_rebound'] = align_reviewed_cities(
        directory.name, cities, world, data['victory_points'], owners, reviews)
    outputs = {path: data, city_path: cities}
    for name in ('manifest.json', 'audit.json'):
        location = directory / name
        document = read_json_source(location)
        summary = document['summary']
        diag = data['diagnostics']
        for key in ('states_anchored', 'states_pooled', 'resource_point_count', 'vp_matched', 'vp_total'):
            if 'strategic_' + key in summary:
                summary['strategic_' + key] = diag[key]
        if 'strategic_values' in document.get('diagnostics', {}):
            document['diagnostics']['strategic_values'] = diag
        outputs[location] = document
    report['changed_files'] = [p.name for p, obj in outputs.items() if read_json_source(p) != obj]
    if write:
        for output, payload in outputs.items():
            write_if_changed(output, payload)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scenario', action='append', choices=SCOPES)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--write', action='store_true')
    args = parser.parse_args()
    changed = False
    for scope in args.scenario or SCOPES:
        report = publish_states(ROOT / 'data/scenarios' / scope, write=args.write)
        print(json.dumps(report), flush=True)
        changed |= bool(report['changed_files'])
    return int(changed and args.check)


if __name__ == '__main__':
    raise SystemExit(main())
