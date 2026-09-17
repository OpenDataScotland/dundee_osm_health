---
title: "Mechanics"
description: "A list of mechanics in Dundee"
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
      mechanics.osm_id,
      mechanics.osm_type,
      mechanics.tags,
      mechanics.geom
  FROM postpass_pointpolygon AS mechanics
  CROSS JOIN dundee
  WHERE
      mechanics.tags @> '{"shop": "car_repair"}'::jsonb
      AND mechanics.geom && dundee.geom
      AND ST_Intersects(mechanics.geom, dundee.geom)
---
