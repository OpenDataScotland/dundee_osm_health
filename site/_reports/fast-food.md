---
title: "Fast Food"
description: "A list of fast food outlets in Dundee"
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
      fast_food_outlets.osm_id,
      fast_food_outlets.osm_type,
      fast_food_outlets.tags,
      fast_food_outlets.geom
  FROM postpass_pointpolygon AS fast_food_outlets
  CROSS JOIN dundee
  WHERE
      fast_food_outlets.tags @> '{"amenity": "fast_food"}'::jsonb
      AND fast_food_outlets.geom && dundee.geom
      AND ST_Intersects(fast_food_outlets.geom, dundee.geom)
---
