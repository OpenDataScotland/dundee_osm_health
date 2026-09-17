---
title: "Gyms"
description: "A list of gyms in Dundee"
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
      gyms.osm_id,
      gyms.osm_type,
      gyms.tags,
      gyms.geom
  FROM postpass_pointpolygon AS gyms
  CROSS JOIN dundee
  WHERE
      (gyms.tags @> '{"leisure": "fitness_centre"}'::jsonb
      OR gyms.tags @> '{"leisure": "sports_centre", "sport": "fitness"}'::jsonb
      )
      AND gyms.geom && dundee.geom
      AND ST_Intersects(gyms.geom, dundee.geom)
---
