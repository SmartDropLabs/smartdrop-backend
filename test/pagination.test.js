const { parsePagination } = require('../src/utils/paginate');


describe('parsePagination', () => {

  test('page=0 should clamp to 1', () => {

    const result = parsePagination({
      page:'0'
    });

    expect(result.page).toBe(1);

  });


  test('limit=0 should use default limit', () => {

    const result = parsePagination({
      limit:'0'
    });

    expect(result.limit).toBe(20);

  });


  test('limit above max should clamp to 100', () => {

    const result = parsePagination({
      limit:'9999'
    });

    expect(result.limit).toBe(100);

  });


  test('non integer values should use defaults', () => {

    const result = parsePagination({
      page:'abc',
      limit:'hello'
    });


    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);

  });

});

// #848
describe('page size cap', () => {
  const { MAX_PAGE_SIZE, clampPageSize } = require('../src/schemas/pagination');

  test('clampPageSize never exceeds the server max', () => {
    expect(clampPageSize('100000')).toBe(MAX_PAGE_SIZE);
    expect(clampPageSize('25')).toBe(25);
  });

  test('clampPageSize falls back for invalid input', () => {
    expect(clampPageSize('abc')).toBe(20);
    expect(clampPageSize('0')).toBe(20);
  });

  test('parsePagination caps limit at MAX_PAGE_SIZE by default', () => {
    expect(parsePagination({ limit: '5000' }).limit).toBe(MAX_PAGE_SIZE);
  });
});
