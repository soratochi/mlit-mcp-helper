#!/usr/bin/env python3
"""
Build minified Japanese municipality dictionary (data/municipalities.min.json)
from MLIT National Land Numerical Information N03 (Administrative Boundaries).

Usage:
    python scripts/build-municipality-dict.py \
        --input raw/n03 \
        --output data/municipalities.min.json \
        --source "MLIT N03"
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon
from shapely.ops import unary_union

PREFECTURES: list[str] = [
    "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
    "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
    "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
    "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
    "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
    "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
    "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
]

# 20 Ordinance-Designated Cities (政令指定都市): (pref_num, city_name) -> parent jis5
DESIGNATED_CITIES: dict[tuple[int, str], str] = {
    (1, "札幌市"): "01100",
    (4, "仙台市"): "04100",
    (11, "さいたま市"): "11100",
    (12, "千葉市"): "12100",
    (14, "横浜市"): "14100",
    (14, "川崎市"): "14130",
    (14, "相模原市"): "14150",
    (15, "新潟市"): "15100",
    (22, "静岡市"): "22100",
    (22, "浜松市"): "22130",
    (23, "名古屋市"): "23100",
    (26, "京都市"): "26100",
    (27, "大阪市"): "27100",
    (27, "堺市"): "27140",
    (28, "神戸市"): "28100",
    (33, "岡山市"): "33100",
    (34, "広島市"): "34100",
    (40, "北九州市"): "40100",
    (40, "福岡市"): "40130",
    (43, "熊本市"): "43100",
}

DEFAULT_ALIASES: dict[str, str] = {
    "東京23区": "13101",
    "丸の内": "13101",
    "銀座": "13102",
    "六本木": "13103",
    "新宿": "13104",
    "渋谷": "13113",
    "池袋": "13116",
    "梅田": "27127",
    "難波": "27128",
    "天神": "40133",
    "博多": "40132",
    "栄": "23106",
    "みなとみらい": "14103",
}

SUPPORTED_EXTS = {".geojson", ".gpkg", ".shp", ".zip"}


def round_coord(value: float, digits: int = 5) -> float:
    rounded = round(float(value), digits)
    return 0.0 if rounded == 0.0 else rounded


def collect_polygons(geom: Any) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return [g for g in geom.geoms if isinstance(g, Polygon) and not g.is_empty]
    if isinstance(geom, GeometryCollection):
        polys: list[Polygon] = []
        for sub in geom.geoms:
            polys.extend(collect_polygons(sub))
        return polys
    return []


def representative_lat_lng(geom: Any) -> tuple[float, float]:
    """
    Pick the largest polygon by latitude-corrected area and return its
    representative_point() so island / exclave geometries do not pull
    coordinates into the ocean.
    """
    polys = collect_polygons(geom)
    if not polys:
        pt = geom.representative_point()
        return round_coord(pt.y, 5), round_coord(pt.x, 5)

    def corrected_area(poly: Polygon) -> float:
        lat_rad = math.radians(poly.centroid.y)
        return poly.area * max(math.cos(lat_rad), 1e-6)

    largest = max(polys, key=corrected_area)
    pt = largest.representative_point()
    return round_coord(pt.y, 5), round_coord(pt.x, 5)


def discover_input_files(input_path: Path) -> list[Path]:
    if input_path.is_file():
        return [input_path]
    if not input_path.is_dir():
        raise FileNotFoundError(f"Input path does not exist: {input_path}")

    files: list[Path] = []
    for ext in (".gpkg", ".geojson", ".shp", ".zip"):
        found = sorted(p for p in input_path.rglob(f"*{ext}") if p.is_file())
        if found:
            files.extend(found)
            # Prefer a single format if multiple formats exist in the same folder
            break

    if not files:
        raise FileNotFoundError(
            f"No supported N03 files ({', '.join(sorted(SUPPORTED_EXTS))}) found in {input_path}"
        )
    return files


def clean_str(val: Any) -> str:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return ""
    text = str(val).strip()
    return "" if text.lower() in ("nan", "none", "null") else text


def extract_name_and_parent(row: pd.Series, pref_num: int) -> tuple[str, str | None, int]:
    """
    Support both classic N03 columns (N03_003=city/county, N03_004=municipality/ward)
    and 2024+ N03 columns (N03_003=county/subpref, N03_004=city/municipality, N03_005=ward).
    Returns (name, parent_city, kind) where kind: 0=municipality, 1=designated_city, 2=ward.
    """
    c3 = clean_str(row.get("N03_003"))
    c4 = clean_str(row.get("N03_004"))
    c5 = clean_str(row.get("N03_005"))

    # 2024+ schema: N03_005 holds ward name, N03_004 holds designated city
    if c5:
        if (pref_num, c4) in DESIGNATED_CITIES:
            return c5, c4, 2
        return c5, c4 or None, 2

    # Classic schema: N03_003 holds designated city, N03_004 holds ward name
    if c3 and (pref_num, c3) in DESIGNATED_CITIES and c4.endswith("区"):
        return c4, c3, 2

    # Regular municipality (or designated city without ward split)
    name = c4 or c3
    if (pref_num, name) in DESIGNATED_CITIES:
        return name, None, 1
    return name, None, 0


def load_n03_dataframe(files: list[Path]) -> gpd.GeoDataFrame:
    frames: list[gpd.GeoDataFrame] = []
    for file_path in files:
        print(f"Reading {file_path} ...", file=sys.stderr)
        gdf = gpd.read_file(file_path)
        if gdf.crs is not None:
            if gdf.crs.to_epsg() != 4326:
                gdf = gdf.to_crs(epsg=4326)
        frames.append(gdf)

    if len(frames) == 1:
        return frames[0]
    combined = pd.concat(frames, ignore_index=True)
    return gpd.GeoDataFrame(combined, geometry="geometry", crs="EPSG:4326")


def build_dictionary(
    gdf: gpd.GeoDataFrame,
    aliases: dict[str, Any],
    source: str,
) -> dict[str, Any]:
    if "N03_007" not in gdf.columns:
        raise KeyError("Expected column 'N03_007' (5-digit JIS municipality code) in N03 dataset")

    grouped_geoms: dict[str, list[Any]] = defaultdict(list)
    meta_by_jis: dict[str, tuple[int, str, str | None, int]] = {}

    for _, row in gdf.iterrows():
        jis5 = clean_str(row.get("N03_007"))
        if not jis5 or not jis5.isdigit() or len(jis5) != 5:
            continue

        geom = row.geometry
        if geom is None or geom.is_empty:
            continue

        pref_num = int(jis5[:2])
        if pref_num < 1 or pref_num > 47:
            continue

        name, parent_city, kind = extract_name_and_parent(row, pref_num)
        if not name or "所属未定地" in name or (parent_city and "所属未定地" in parent_city):
            continue

        grouped_geoms[jis5].append(geom)
        if jis5 not in meta_by_jis:
            meta_by_jis[jis5] = (pref_num, name, parent_city, kind)

    items: list[list[Any]] = []
    wards_geoms_by_city: dict[tuple[int, str], list[Any]] = defaultdict(list)

    for jis5 in sorted(grouped_geoms.keys()):
        pref_num, name, parent_city, kind = meta_by_jis[jis5]
        merged = unary_union(grouped_geoms[jis5])
        if merged is None or merged.is_empty:
            continue

        lat, lng = representative_lat_lng(merged)
        west, south, east, north = merged.bounds

        items.append([
            jis5,
            pref_num,
            name,
            parent_city,
            kind,
            lat,
            lng,
            round_coord(west, 5),
            round_coord(south, 5),
            round_coord(east, 5),
            round_coord(north, 5),
        ])

        if kind == 2 and parent_city and (pref_num, parent_city) in DESIGNATED_CITIES:
            wards_geoms_by_city[(pref_num, parent_city)].append(merged)

    # Synthesize parent records for all 20 designated cities present in ward data
    existing_jis = {item[0] for item in items}
    for (pref_num, city_name), city_jis5 in DESIGNATED_CITIES.items():
        if city_jis5 in existing_jis:
            continue
        ward_geoms = wards_geoms_by_city.get((pref_num, city_name))
        if not ward_geoms:
            continue
        city_merged = unary_union(ward_geoms)
        if city_merged is None or city_merged.is_empty:
            continue
        lat, lng = representative_lat_lng(city_merged)
        west, south, east, north = city_merged.bounds
        items.append([
            city_jis5,
            pref_num,
            city_name,
            None,
            1,
            lat,
            lng,
            round_coord(west, 5),
            round_coord(south, 5),
            round_coord(east, 5),
            round_coord(north, 5),
        ])

    items.sort(key=lambda r: r[0])

    # Pre-generate duplicates map (standalone municipality name -> list of jis5)
    by_name: dict[str, list[str]] = defaultdict(list)
    for item in items:
        by_name[item[2]].append(item[0])
    duplicates = {
        name: sorted(codes)
        for name, codes in sorted(by_name.items())
        if len(codes) > 1
    }

    return {
        "version": 1,
        "source": source,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "prefs": PREFECTURES,
        "records": items,
        "duplicates": duplicates,
        "aliases": aliases,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build minified municipality dictionary from MLIT N03 data."
    )
    parser.add_argument(
        "--input",
        required=True,
        help="Path to N03 file (.geojson/.gpkg/.shp/.zip) or directory",
    )
    parser.add_argument(
        "--output",
        default="data/municipalities.min.json",
        help="Output path for minified JSON dictionary",
    )
    parser.add_argument(
        "--aliases",
        default=None,
        help="Optional JSON file mapping alias strings to JIS codes or names",
    )
    parser.add_argument(
        "--source",
        default="MLIT N03",
        help="Source label stored in metadata",
    )

    args = parser.parse_args()

    aliases = dict(DEFAULT_ALIASES)
    if args.aliases:
        alias_path = Path(args.aliases)
        with alias_path.open("r", encoding="utf-8") as f:
            user_aliases = json.load(f)
        if not isinstance(user_aliases, dict):
            raise ValueError("--aliases JSON must be an object mapping alias -> jis5 or list")
        aliases.update(user_aliases)

    files = discover_input_files(Path(args.input))
    gdf = load_n03_dataframe(files)
    result = build_dictionary(gdf, aliases=aliases, source=args.source)

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, separators=(",", ":"))

    print(
        f"Wrote {len(result['records'])} municipalities "
        f"({len(result['duplicates'])} duplicate names) to {output_path}",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
