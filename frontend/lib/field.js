// `noname=yes` records that a mapper has checked and the feature really has no name
function isConfirmedNameless(field, tags) {
  return field.tag === "name" && !tags.name && tags.noname === "yes";
}

export function hasTableField(field, tags) {
  if (field.tag === "addr:*") {
    return !!((tags["addr:street"] || tags["addr:place"]) && tags["addr:postcode"]);
  }
  return !!tags[field.tag] || isConfirmedNameless(field, tags);
}

export function getTableFieldValue(field, tags, addressValue) {
  if (field.tag === "addr:*") return addressValue;
  if (isConfirmedNameless(field, tags)) return "No name";
  return tags[field.tag] || "";
}
