---
title: "Car Parks"
description: "A list of car parks in Dundee"
query: |
  WITH dundee AS (
      SELECT geom
      FROM postpass_polygon
      WHERE
          osm_type = 'R'
          AND tags @> '{
              "boundary": "administrative",
              "admin_level": "6",
              "name": "Dundee City"
          }'::jsonb
  )
  SELECT
      car_parks.osm_id,
      car_parks.osm_type,
      car_parks.tags,
      car_parks.geom
  FROM postpass_pointpolygon AS car_parks
  CROSS JOIN dundee
  WHERE
      car_parks.tags @> '{"amenity": "parking"}'::jsonb
      AND car_parks.geom && dundee.geom
      AND ST_Intersects(car_parks.geom, dundee.geom)
table_fields:
    - display_name: "Name"
      tag: "name"
    - display_name: "Type"
      tag: "parking"
    - display_name: "Hours"
      tag: "opening_hours"
---
